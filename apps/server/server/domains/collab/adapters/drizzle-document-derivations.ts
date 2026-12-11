import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  documentBlockRooms,
  documentBlocks,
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
import { livingDocumentSql } from "../../tree/index.js";
import { documentHash } from "../domain/document-derivations.js";
import {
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
    properties: outputs.properties,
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
    async captureBatch(documentIds) {
      if (documentIds.length === 0) return [];
      return runInDrizzleTransaction(db, async () => {
        const tx = currentDrizzleDb(db);
        const rows = await tx
          .select({
            id: documents.id,
            projectId: documents.projectId,
            userId: documents.userId,
            contentSeq: documents.contentSeq,
            locationVersion: liveLocationVersion,
            inLive: sql<boolean>`${treeNodes.trashRecord} IS NULL AND ${treeNodes.id} IS NOT NULL`,
          })
          .from(documents)
          .leftJoin(treeNodes, eq(treeNodes.id, documents.id))
          .where(inArray(documents.id, [...documentIds]));
        const loadedDocs: LoroDocument[] = [];
        try {
          const settled = await Promise.allSettled(
            rows.map(async (row) => {
              const documentId = row.id as DocumentId;
              // Settle both so a doc that loads after the address lookup fails is still freed.
              const [addressResult, docResult] = await Promise.allSettled([
                lastAddress(documentId),
                readLive(documentId),
              ]);
              if (docResult.status === "fulfilled") loadedDocs.push(docResult.value);
              if (addressResult.status === "rejected") throw addressResult.reason;
              if (docResult.status === "rejected") throw docResult.reason;
              const address = addressResult.value;
              const doc = docResult.value;
              if (row.inLive && !address) {
                throw new Error(`Missing canonical URI for live document ${documentId}`);
              }
              const holderUri = address && !address.deleted ? address.uri : null;
              return {
                documentId,
                holderUri,
                owner: { projectId: row.projectId, userId: row.userId },
                doc,
                watermark: {
                  contentSeq: row.contentSeq,
                  locationVersion: row.locationVersion,
                  extractorVersion: DOCUMENT_EXTRACTOR_VERSION,
                },
              } satisfies DocumentDerivationCut;
            }),
          );
          const failed = settled.find((result) => result.status === "rejected");
          if (failed?.status === "rejected") throw failed.reason;
          return settled.map(
            (result) => (result as PromiseFulfilledResult<DocumentDerivationCut>).value,
          );
        } catch (error) {
          for (const doc of loadedDocs) doc.docs.free();
          throw error;
        }
      });
    },
    async certify(cut, outputs, at) {
      const writeKeys = keysForOwner(cut.owner);
      return runInDrizzleTransaction(db, { label: "derivation.certify", writeKeys }, async () => {
        const tx = currentDrizzleDb(db);
        return certifyDocumentDerivation(tx, cut, outputs, at);
      });
    },
    async certifyBatch(entries, at) {
      if (entries.length === 0) return [];
      const results = new Array<boolean>(entries.length).fill(false);
      const groups = new Map<
        string,
        {
          owner: DocumentDerivationCut["owner"];
          items: {
            index: number;
            cut: DocumentDerivationCut;
            outputs: DocumentDerivationOutputs;
          }[];
        }
      >();
      for (let index = 0; index < entries.length; index++) {
        const entry = entries[index] as (typeof entries)[number];
        const owner = entry.cut.owner;
        const key = owner.projectId
          ? `project:${owner.projectId}`
          : `account:${owner.userId ?? ""}`;
        let group = groups.get(key);
        if (!group) {
          group = { owner, items: [] };
          groups.set(key, group);
        }
        group.items.push({ index, ...entry });
      }
      for (const { owner, items } of groups.values()) {
        const writeKeys = keysForOwner(owner);
        await runInDrizzleTransaction(
          db,
          { label: "derivation.certify_batch", writeKeys },
          async () => {
            const tx = currentDrizzleDb(db);
            for (const item of items) {
              results[item.index] = await certifyDocumentDerivation(tx, item.cut, item.outputs, at);
            }
          },
        );
      }
      return results;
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
