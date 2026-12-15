import type { DocumentId, UserId } from "@meridian/contracts";
import { loroRoomName } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import {
  agentEditWidCounters,
  documentBlockRooms,
  documentEdits,
  documentForks,
  documentLinks,
  documentOriginals,
  documentPreviousLocations,
  documentSnapshots,
  documents,
  projects,
  threadDocuments,
  threadShownLinks,
  userRecentDocuments,
} from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runAfterDrizzleCommit,
} from "../../shared/drizzle-transaction.js";

import { keysForOwner } from "../../shared/write-key-owners.js";

const liveRoomKey = (documentId: DocumentId) => loroRoomName({ kind: "live", documentId });

export type Released = { documentIds: DocumentId[]; storageUrls: string[] };

export type DocumentContentEnd = {
  endRooms(documentIds: readonly DocumentId[]): Promise<void>;
  evidence: {
    forgetFrontiers(rooms: { accountId: UserId; documentIds: readonly string[] }): Promise<void>;
  };
};

export async function releaseDocumentContent(
  db: Database,
  collab: DocumentContentEnd,
  documentIds: readonly DocumentId[],
): Promise<Released> {
  if (documentIds.length === 0) return { documentIds: [], storageUrls: [] };
  const tx = currentDrizzleDb(db);
  const held = await tx
    .select({
      id: documents.id,
      accountId: sql<UserId>`coalesce(${projects.userId}, ${documents.userId})`,
      storageUrl: documents.storageUrl,
      projectId: documents.projectId,
      userId: documents.userId,
    })
    .from(documents)
    .leftJoin(projects, eq(projects.id, documents.projectId))
    .where(and(inArray(documents.id, [...documentIds]), isNull(documents.contentPurgedAt)));
  for (const row of held) requireWriteKeys(keysForOwner(row));
  const list = held.map(({ id }) => id as DocumentId);
  if (list.length === 0) return { documentIds: [], storageUrls: [] };

  const releasedLinks = await tx
    .delete(documentOriginals)
    .where(inArray(documentOriginals.documentId, list))
    .returning({ originalDocumentId: documentOriginals.originalDocumentId });
  await tx.delete(documentOriginals).where(inArray(documentOriginals.originalDocumentId, list));

  const listSet = new Set<DocumentId>(list);
  const candidateOriginals = [
    ...new Set(
      releasedLinks
        .map(({ originalDocumentId }) => originalDocumentId)
        .filter((id) => !listSet.has(id)),
    ),
  ];
  if (candidateOriginals.length > 0) {
    const stillReferenced = new Set(
      (
        await tx
          .select({ originalDocumentId: documentOriginals.originalDocumentId })
          .from(documentOriginals)
          .where(inArray(documentOriginals.originalDocumentId, candidateOriginals))
      ).map(({ originalDocumentId }) => originalDocumentId),
    );
    const unreferencedOriginals = candidateOriginals.filter((id) => !stillReferenced.has(id));
    if (unreferencedOriginals.length > 0) {
      const originalRows = await tx
        .select({
          id: documents.id,
          accountId: sql<UserId>`coalesce(${projects.userId}, ${documents.userId})`,
          storageUrl: documents.storageUrl,
          projectId: documents.projectId,
          userId: documents.userId,
        })
        .from(documents)
        .leftJoin(projects, eq(projects.id, documents.projectId))
        .where(
          and(inArray(documents.id, unreferencedOriginals), isNull(documents.contentPurgedAt)),
        );
      for (const row of originalRows) {
        requireWriteKeys(keysForOwner(row));
        held.push(row);
        list.push(row.id as DocumentId);
      }
    }
  }

  runAfterDrizzleCommit(() => collab.endRooms(list));
  await tx.delete(documentForks).where(inArray(documentForks.documentId, list));
  await tx
    .delete(documentSnapshots)
    .where(inArray(documentSnapshots.roomKey, list.map(liveRoomKey)));
  await tx.delete(documentBlockRooms).where(inArray(documentBlockRooms.documentId, list));
  await tx.delete(documentLinks).where(inArray(documentLinks.sourceDocumentId, list));
  const byAccount = new Map<UserId, DocumentId[]>();
  for (const { id, accountId } of held)
    byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), id as DocumentId]);
  for (const [accountId, ids] of byAccount)
    await collab.evidence.forgetFrontiers({ accountId, documentIds: ids });
  await tx.delete(threadShownLinks).where(inArray(threadShownLinks.documentId, list));
  await tx.delete(threadDocuments).where(inArray(threadDocuments.documentId, list));
  await tx.delete(userRecentDocuments).where(inArray(userRecentDocuments.documentId, list));
  await tx
    .delete(documentPreviousLocations)
    .where(inArray(documentPreviousLocations.documentId, list));
  await tx.delete(agentEditWidCounters).where(inArray(agentEditWidCounters.documentId, list));
  await tx.delete(documentEdits).where(inArray(documentEdits.documentId, list));
  const purgedAt = new Date();
  await tx
    .update(documents)
    .set({
      contentPurgedAt: purgedAt,
      storageUrl: null,
      mimeType: null,
      sizeBytes: null,
      metadata: {},
      updatedAt: purgedAt,
    })
    .where(inArray(documents.id, list));
  return {
    documentIds: list,
    storageUrls: held.flatMap(({ storageUrl }) => (storageUrl ? [storageUrl] : [])),
  };
}
