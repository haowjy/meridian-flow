import type { DraftId } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  documentBlockRooms,
  documentBlocks,
  documentForks,
  documents,
  treeNodes,
} from "@meridian/database";
import { and, eq, inArray, isNull, lte, ne, not, or, type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { BlockText } from "../domain/ports/block-text.js";
import { DOCUMENT_EXTRACTOR_VERSION } from "../domain/ports/document-derivations.js";

export const liveLocationVersion = sql<bigint>`coalesce(${treeNodes.locationVersion}, 0)`.mapWith(
  BigInt,
);

const contentBehind = ne(documentBlockRooms.cutContentSeq, documents.contentSeq);
const locationBehind = sql`${documentBlockRooms.cutLocationVersion} <> coalesce(${treeNodes.locationVersion}, 0)`;
const otherExtractor = ne(documentBlockRooms.extractorVersion, DOCUMENT_EXTRACTOR_VERSION);

export const contentStaleForReaders = or(
  isNull(documentBlockRooms.roomId),
  contentBehind,
  otherExtractor,
) as SQL;

export const locationStaleForReaders = or(contentStaleForReaders, locationBehind) as SQL;

/**
 * What the sweep should derive: no room, or behind and written by this build or an older one.
 * Builds overlap briefly in a deploy; a room a newer extractor certified is that build's to keep
 * current, and certify refuses this build's writes to it, so retrying it only burns attempts.
 */
export const staleForSweep = or(
  isNull(documentBlockRooms.roomId),
  and(
    lte(documentBlockRooms.extractorVersion, DOCUMENT_EXTRACTOR_VERSION),
    or(contentBehind, locationBehind, otherExtractor),
  ),
) as SQL;

export function createDrizzleBlockText(db: Database): BlockText {
  const contentCurrent = (ids: DocumentId[]) =>
    and(inArray(documentBlockRooms.documentId, ids), not(contentStaleForReaders));
  const locationCurrent = (ids: DocumentId[]) =>
    and(inArray(documentBlockRooms.documentId, ids), not(locationStaleForReaders));
  const unforked = (draft: DraftId | null) =>
    draft
      ? sql`not exists (select 1 from ${documentForks} where ${documentForks.documentId} = ${documents.id}
          and ${documentForks.draftId} = ${draft})`
      : undefined;
  return {
    async grepTexts(ids, { draft }) {
      if (!ids.length) return new Map();
      // The watermark and the text come from one snapshot: one statement.
      const rows = await currentDrizzleDb(db)
        .select({
          id: documentBlockRooms.documentId,
          text: sql<string>`coalesce((
            select string_agg(${documentBlocks.text}, E'\n' order by o.position)
            from unnest(${documentBlockRooms.blockOrder}) with ordinality as o(block_id, position)
            join ${documentBlocks} on ${documentBlocks.roomId} = ${documentBlockRooms.roomId}
              and ${documentBlocks.blockId} = o.block_id
          ), '')`,
        })
        .from(documentBlockRooms)
        .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
        .leftJoin(treeNodes, eq(treeNodes.id, documents.id))
        .where(and(locationCurrent(ids), unforked(draft)));
      return new Map(rows.map((row) => [row.id, row.text]));
    },
    async wordCounts(ids) {
      if (!ids.length) return new Map();
      const rows = await currentDrizzleDb(db)
        .select({ id: documentBlockRooms.documentId, words: documentBlockRooms.wordCount })
        .from(documentBlockRooms)
        .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
        .where(contentCurrent(ids));
      return new Map(rows.map((row) => [row.id, row.words]));
    },
    async properties(ids, { draft }) {
      if (!ids.length) return new Map();
      // The watermark and the properties come from one snapshot: one statement.
      const rows = await currentDrizzleDb(db)
        .select({
          id: documentBlockRooms.documentId,
          properties: documentBlockRooms.properties,
        })
        .from(documentBlockRooms)
        .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
        .where(and(contentCurrent(ids), unforked(draft)));
      return new Map(rows.map((row) => [row.id, row.properties]));
    },
  };
}
