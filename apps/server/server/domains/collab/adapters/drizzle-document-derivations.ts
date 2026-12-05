import type { LoroDocument } from "@meridian/agent-edit/integration";
import { canonicalLeaf, readSegment } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import {
  documentBlockRooms,
  documentBlocks,
  documentComments,
  documentLinks,
  documents,
  treeNodes,
} from "@meridian/database";
import { and, asc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDb,
  requireWriteKeys,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { keysForOwner } from "../../../shared/write-key-owners.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import type { DocumentLastAddress } from "../../tree/index.js";
import { commentFolderNameSql, livingDocumentSql, rememberCommentOwner } from "../../tree/index.js";
import { documentHash } from "../domain/document-derivations.js";
import {
  type DerivedComment,
  DOCUMENT_EXTRACTOR_VERSION,
  type DocumentDerivationCut,
  type DocumentDerivationOutputs,
  type DocumentDerivationStore,
} from "../domain/ports/document-derivations.js";
import { liveLocationVersion, staleForSweep } from "./drizzle-block-text.js";

export type ReadLiveCopy = (documentId: DocumentId) => Promise<LoroDocument>;

/**
 * Read the watermark before the room. Saves and moves that race this read will
 * advance the watermark and keep certification from publishing the cut.
 */
export async function captureDocumentDerivation(
  tx: DrizzleDb,
  documentId: DocumentId,
  lastAddress: DocumentLastAddress,
  readLive: ReadLiveCopy,
): Promise<DocumentDerivationCut | null> {
  const [row] = await tx
    .select({
      projectId: documents.projectId,
      userId: documents.userId,
      contentSeq: documents.contentSeq,
      locationVersion: liveLocationVersion,
      inLive: sql<boolean>`${treeNodes.trashRecord} IS NULL AND ${treeNodes.id} IS NOT NULL`,
    })
    .from(documents)
    .leftJoin(treeNodes, eq(treeNodes.id, documents.id))
    .where(eq(documents.id, documentId))
    .limit(1);
  if (!row) return null;
  const address = await lastAddress(documentId);
  if (row.inLive && !address)
    throw new Error(`Missing canonical URI for live document ${documentId}`);
  const holderUri = address && !address.deleted ? address.uri : null;
  return {
    documentId,
    holderUri,
    owner: { projectId: row.projectId, userId: row.userId },
    doc: await readLive(documentId),
    watermark: {
      contentSeq: row.contentSeq,
      locationVersion: row.locationVersion,
      extractorVersion: DOCUMENT_EXTRACTOR_VERSION,
    },
  };
}

/** Rows per statement: bounded by the driver's parameter limit. */
const WRITE_CHUNK = 1000;

const EMPTY_DOCUMENT_HASH = documentHash([], []);

function chunks<T>(rows: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < rows.length; at += WRITE_CHUNK) out.push(rows.slice(at, at + WRITE_CHUNK));
  return out;
}

function commentOwnerFromAbout(documentId: DocumentId, about: string) {
  const { name, suffix } = readSegment(canonicalLeaf(about));
  return sql`(
    WITH RECURSIVE ancestors AS (
      SELECT t.parent_id, t.list_id, false AS is_comment_folder
      FROM ${treeNodes} t WHERE t.id = ${documentId}
      UNION ALL
      SELECT f.parent_id, f.list_id, ${commentFolderNameSql(sql`f.name`)}
      FROM ancestors a JOIN ${treeNodes} f ON f.id = a.parent_id
      WHERE NOT a.is_comment_folder
    ),
    siblings AS (
      SELECT t.id FROM ancestors a
      JOIN ${treeNodes} t ON t.list_id = a.list_id AND t.parent_id IS NOT DISTINCT FROM a.parent_id
      JOIN ${documents} d ON d.id = t.id
      WHERE a.is_comment_folder AND t.kind = 'document' AND t.trash_record IS NULL
        AND d.content_purged_at IS NULL AND t.name = ${name}
        ${suffix ? sql`AND t.suffix = ${suffix}` : sql``}
      LIMIT 2
    )
    SELECT CASE count(*) WHEN 1 THEN (array_agg(id))[1] END FROM siblings
  )`;
}

async function certifyComment(
  tx: DrizzleDb,
  documentId: DocumentId,
  projectId: typeof documents.$inferSelect.projectId,
  comment: DerivedComment | null,
  materializedOwner: DocumentId | undefined,
  at: Date,
): Promise<void> {
  if (!comment) {
    await tx.delete(documentComments).where(eq(documentComments.documentId, documentId));
    return;
  }
  const { status, author, about, tags, preview, replyCount } = comment;
  const values = { projectId, status, author, tags, preview, replyCount, updatedAt: at };
  const [certified] = await tx
    .insert(documentComments)
    .values({
      ...values,
      documentId,
      ownerDocumentId:
        materializedOwner ?? (about ? commentOwnerFromAbout(documentId, about) : null),
    })
    .onConflictDoUpdate({
      target: documentComments.documentId,
      set: {
        ...values,
        ownerDocumentId:
          materializedOwner ??
          sql`coalesce(${documentComments.ownerDocumentId}, excluded.owner_document_id)`,
      },
    })
    .returning({ owner: documentComments.ownerDocumentId });
  if (certified?.owner) await rememberCommentOwner(tx, documentId, certified.owner);
}

/**
 * The caller holds the document owner's write key. The outputs arrive already
 * normalized and hashed: nothing here reads block text back, and the block diff writes only the
 * blocks whose content hash changed.
 */
export async function certifyDocumentDerivation(
  tx: DrizzleDb,
  cut: DocumentDerivationCut,
  outputs: DocumentDerivationOutputs,
  at: Date,
): Promise<boolean> {
  const w = cut.watermark;
  const [content] = await tx
    .select({
      seq: documents.contentSeq,
      metadata: documents.metadata,
      projectId: documents.projectId,
      userId: documents.userId,
      purgedAt: documents.contentPurgedAt,
    })
    .from(documents)
    .where(eq(documents.id, cut.documentId))
    .limit(1);
  if (!content || content.purgedAt || content.seq !== w.contentSeq) return false;
  requireWriteKeys(keysForOwner(content));
  const [location] = await tx
    .select({ version: treeNodes.locationVersion })
    .from(treeNodes)
    .where(eq(treeNodes.id, cut.documentId));
  if ((location?.version ?? 0n) !== w.locationVersion) return false;
  const [room] = await tx
    .select()
    .from(documentBlockRooms)
    .where(eq(documentBlockRooms.documentId, cut.documentId))
    .limit(1);
  if (room && room.extractorVersion > w.extractorVersion) return false;
  if (
    room &&
    room.cutContentSeq === w.contentSeq &&
    room.cutLocationVersion === w.locationVersion &&
    room.extractorVersion === w.extractorVersion
  )
    return true;
  const edited = !(room?.documentHash ?? EMPTY_DOCUMENT_HASH).equals(outputs.documentHash);
  const [updated] = await tx
    .update(documents)
    .set({
      sizeBytes: outputs.documentBytes,
      ...(edited ? { updatedAt: at } : {}),
    })
    .where(eq(documents.id, cut.documentId))
    .returning({ id: documents.id });
  if (!updated) return false;

  const blockOrder = outputs.blocks.map((block) => block.id);
  const roomValues = {
    wordCount: outputs.wordCount,
    documentHash: outputs.documentHash,
    cutContentSeq: w.contentSeq,
    cutLocationVersion: w.locationVersion,
    extractorVersion: w.extractorVersion,
  };
  let roomId: number;
  if (room) {
    roomId = room.roomId;
    const orderMoved =
      room.blockOrder.length !== blockOrder.length ||
      room.blockOrder.some((id, index) => id !== blockOrder[index]);
    await tx
      .update(documentBlockRooms)
      .set({ ...roomValues, ...(orderMoved ? { blockOrder } : {}) })
      .where(eq(documentBlockRooms.roomId, roomId));
  } else {
    const [created] = await tx
      .insert(documentBlockRooms)
      .values({ documentId: cut.documentId, blockOrder, ...roomValues })
      .returning({ roomId: documentBlockRooms.roomId });
    roomId = (created as { roomId: number }).roomId;
  }

  const stored = new Map(
    (room
      ? await tx
          .select({ blockId: documentBlocks.blockId, contentHash: documentBlocks.contentHash })
          .from(documentBlocks)
          .where(eq(documentBlocks.roomId, roomId))
      : []
    ).map((row) => [row.blockId, row.contentHash]),
  );
  const kept = new Set(blockOrder);
  const removed = [...stored.keys()].filter((id) => !kept.has(id));
  for (const ids of chunks(removed))
    await tx
      .delete(documentBlocks)
      .where(and(eq(documentBlocks.roomId, roomId), inArray(documentBlocks.blockId, ids)));
  const current = room?.extractorVersion === w.extractorVersion;
  const written = outputs.blocks.filter(
    (block) => !(current && stored.get(block.id)?.equals(block.contentHash)),
  );
  for (const rows of chunks(written))
    await tx
      .insert(documentBlocks)
      .values(
        rows.map((block) => ({
          roomId,
          blockId: block.id,
          text: block.text,
          contentHash: block.contentHash,
        })),
      )
      .onConflictDoUpdate({
        target: [documentBlocks.roomId, documentBlocks.blockId],
        set: {
          text: sql`excluded.text`,
          contentHash: sql`excluded.content_hash`,
        },
      });

  await tx.delete(documentLinks).where(eq(documentLinks.sourceDocumentId, cut.documentId));
  if (outputs.links.length)
    await tx
      .insert(documentLinks)
      .values(outputs.links.map((row) => ({ ...row, sourceDocumentId: cut.documentId })));
  await certifyComment(
    tx,
    cut.documentId,
    content.projectId,
    outputs.comment,
    writingCommentMetadata(content.metadata)?.ownerDocumentId as DocumentId | undefined,
    at,
  );
  return true;
}

export type AheadRegistrationRecovery = {
  registerUnregistered(
    scope: { documentId: DocumentId } | undefined,
    page: { after?: string; limit: number },
  ): Promise<{ registered: number; next: string | null }>;
};

const AHEAD_RECOVERY_PAGE = 100;

export function createDrizzleDocumentDerivationStore(
  db: Database,
  lastAddress: DocumentLastAddress,
  readLive: ReadLiveCopy,
  aheads?: { registry: AheadRegistrationRecovery; eventSink?: EventSink },
): DocumentDerivationStore {
  const page = async (
    scope: Parameters<AheadRegistrationRecovery["registerUnregistered"]>[0],
    after: string | undefined,
  ): Promise<{ registered: number; next: string | null }> => {
    if (!aheads) return { registered: 0, next: null };
    try {
      return await aheads.registry.registerUnregistered(scope, {
        after,
        limit: AHEAD_RECOVERY_PAGE,
      });
    } catch (cause) {
      if (aheads.eventSink)
        emitEvent(aheads.eventSink, {
          level: "warn",
          source: "collab.document_derivation",
          name: "ahead_registration.failed",
          payload: unknownToEventPayload(cause),
        });
      return { registered: 0, next: null };
    }
  };
  const drain = async (scope: Parameters<typeof page>[0]) => {
    let registered = 0;
    let after: string | undefined;
    do {
      const progress = await page(scope, after);
      registered += progress.registered;
      after = progress.next ?? undefined;
    } while (after);
    return registered;
  };
  return {
    async registerAheads(documentId) {
      const register = async () => {
        await drain({ documentId });
      };
      await runAfterDrizzleCommit(register);
    },
    recoverAheads: (after) => page(undefined, after),
    capture(documentId) {
      return runInDrizzleTransaction(db, () =>
        captureDocumentDerivation(currentDrizzleDb(db), documentId, lastAddress, readLive),
      );
    },
    async certify(cut, outputs, at) {
      const writeKeys = keysForOwner(cut.owner);
      return runInDrizzleTransaction(db, { label: "derivation.certify", writeKeys }, async () => {
        const tx = currentDrizzleDb(db);
        return certifyDocumentDerivation(tx, cut, outputs, at);
      });
    },
    async stale(page) {
      const rows = await currentDrizzleDb(db)
        .select({ id: documents.id })
        .from(documents)
        .leftJoin(treeNodes, eq(treeNodes.id, documents.id))
        .leftJoin(documentBlockRooms, eq(documentBlockRooms.documentId, documents.id))
        .where(
          and(
            livingDocumentSql(documents.id),
            isNull(documents.storageUrl),
            staleForSweep,
            page?.only ? eq(documents.id, page.only) : undefined,
            page?.after ? gt(documents.id, page.after) : undefined,
          ),
        )
        .orderBy(asc(documents.id))
        .limit(page?.limit ?? 100);
      return rows.map((row) => row.id as DocumentId);
    },
  };
}
