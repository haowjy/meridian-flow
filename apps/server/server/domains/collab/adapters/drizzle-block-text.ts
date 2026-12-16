import type { DraftId } from "@meridian/contracts";
import type { DocumentId, TreeListId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import {
  documentBlockRooms,
  documentBlocks,
  documentForks,
  documentLinks,
  documents,
  linkAheadRefs,
  treeNodes,
} from "@meridian/database";
import { and, eq, inArray, isNotNull, isNull, lte, ne, not, or, type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import {
  type ChapterLinkSummary,
  LIVE_TREE,
  listIdOf,
  visibleDocuments,
  visibleDocumentsSql,
} from "../../tree/index.js";
import type { BlockText } from "../domain/ports/block-text.js";
import { DOCUMENT_EXTRACTOR_VERSION } from "../domain/ports/document-derivations.js";

export const liveLocationVersion = sql<bigint>`coalesce(${treeNodes.locationVersion}, 0)`.mapWith(
  BigInt,
);

const contentBehind = ne(documentBlockRooms.cutContentSeq, documents.contentSeq);
const locationBehind = sql`${documentBlockRooms.cutLocationVersion} <> coalesce(${treeNodes.locationVersion}, 0)`;
const otherExtractor = ne(documentBlockRooms.extractorVersion, DOCUMENT_EXTRACTOR_VERSION);

export const staleForReaders = or(
  isNull(documentBlockRooms.roomId),
  contentBehind,
  otherExtractor,
) as SQL;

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
  const current = (ids: DocumentId[]) =>
    and(inArray(documentBlockRooms.documentId, ids), not(staleForReaders));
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
        .where(and(current(ids), unforked(draft)));
      return new Map(rows.map((row) => [row.id, row.text]));
    },
    async wordCounts(ids) {
      if (!ids.length) return new Map();
      const rows = await currentDrizzleDb(db)
        .select({ id: documentBlockRooms.documentId, words: documentBlockRooms.wordCount })
        .from(documentBlockRooms)
        .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
        .where(current(ids));
      return new Map(rows.map((row) => [row.id, row.words]));
    },
    async properties(ids) {
      if (!ids.length) return new Map();
      const rows = await currentDrizzleDb(db)
        .select({ id: documentBlockRooms.documentId, properties: documentBlockRooms.properties })
        .from(documentBlockRooms)
        .innerJoin(documents, eq(documents.id, documentBlockRooms.documentId))
        .where(current(ids));
      return new Map(rows.map((row) => [row.id, row.properties]));
    },
    async listProperties(list) {
      const listId = await listIdOf(db, list);
      if (!listId) return [];
      const visible = visibleDocuments(LIVE_TREE);
      const rows = await currentDrizzleDb(db)
        .select({
          id: visible.id,
          properties: documentBlockRooms.properties,
        })
        .from(visible)
        .innerJoin(documents, eq(documents.id, visible.id))
        .innerJoin(documentBlockRooms, eq(documentBlockRooms.documentId, visible.id))
        .where(
          and(
            eq(visible.listId, listId as TreeListId),
            eq(visible.fileType, "markdown"),
            eq(visible.kindInTree, "normal"),
            not(staleForReaders),
            isNotNull(documentBlockRooms.properties),
          ),
        );
      return rows.filter(
        (row): row is { id: DocumentId; properties: Record<string, JsonValue> } =>
          row.properties !== null,
      );
    },
    async listDocumentStats(list) {
      const listId = await listIdOf(db, list);
      if (!listId) return [];
      const visible = visibleDocuments(LIVE_TREE);
      const rows = await currentDrizzleDb(db)
        .select({
          id: visible.id,
          updatedAt: documents.updatedAt,
          sizeBytes: documents.sizeBytes,
          wordCount: documentBlockRooms.wordCount,
        })
        .from(visible)
        .innerJoin(documents, eq(documents.id, visible.id))
        .leftJoin(
          documentBlockRooms,
          and(eq(documentBlockRooms.documentId, visible.id), not(staleForReaders)),
        )
        .where(and(eq(visible.listId, listId as TreeListId), eq(visible.kindInTree, "normal")));
      return rows.map((row) => ({
        id: row.id as DocumentId,
        updatedAt: row.updatedAt,
        wordCount: row.wordCount ?? null,
        sizeBytes: row.sizeBytes ?? null,
      }));
    },
    async chapterLinkSummaries({ kind, listId, view, ownerIds }) {
      if (ownerIds && !ownerIds.length) return { fresh: [], staleIds: [] };
      const tx = currentDrizzleDb(db);
      const visible = visibleDocuments(view);
      const draft = view.kind === "draft" ? view.draftId : null;
      const freshCondition = draft
        ? (and(not(staleForReaders), unforked(draft)) as SQL)
        : not(staleForReaders);
      const ownerExpr = linkTarget(draft);
      const ownerFilter = ownerIds
        ? or(
            not(freshCondition),
            sql`${ownerExpr} in (${sql.join(
              ownerIds.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})`,
          )
        : undefined;
      // Visible files of this kind, freshness watermark, owner link, and properties from one snapshot.
      const rows = await tx
        .select({
          id: visible.id,
          fresh: sql<boolean>`(${freshCondition})`,
          ownerId: ownerExpr,
          properties: documentBlockRooms.properties,
        })
        .from(visible)
        .innerJoin(documents, eq(documents.id, visible.id))
        .leftJoin(documentBlockRooms, eq(documentBlockRooms.documentId, visible.id))
        .leftJoin(
          documentLinks,
          and(eq(documentLinks.sourceDocumentId, visible.id), eq(documentLinks.first, true)),
        )
        .leftJoin(linkAheadRefs, eq(linkAheadRefs.aheadId, documentLinks.aheadId))
        .where(
          and(
            eq(visible.listId, listId),
            eq(visible.fileType, "markdown"),
            eq(visible.kindInTree, kind),
            ownerFilter,
          ),
        )
        .orderBy(visible.id);
      const fresh: ChapterLinkSummary[] = [];
      const staleIds: DocumentId[] = [];
      for (const row of rows) {
        if (row.fresh) {
          fresh.push({ id: row.id, ownerId: row.ownerId, properties: row.properties });
        } else {
          staleIds.push(row.id);
        }
      }
      return { fresh, staleIds };
    },
    async proseNoteLinks({ listId, view }) {
      const draft = view.kind === "draft" ? view.draftId : null;
      // Live derived rows only: a document forked in a Work counts its Live text until Apply.
      const rows = await currentDrizzleDb(db).execute<{
        document_id: DocumentId;
        note_id: DocumentId;
      }>(
        sql`select distinct source.id as document_id, note.id as note_id
          from ${visibleDocumentsSql(view)} source
          join ${documentLinks} on ${documentLinks.sourceDocumentId} = source.id
          left join ${linkAheadRefs} on ${linkAheadRefs.aheadId} = ${documentLinks.aheadId}
          join ${visibleDocumentsSql(view)} note on note.id = ${linkTarget(draft)}
          where source.list_id = ${listId} and source.kind_in_tree = 'normal'
            and source.file_type = 'markdown'
            and note.list_id = ${listId} and note.kind_in_tree = 'note'`,
      );
      return rows.map((row) => ({ documentId: row.document_id, noteId: row.note_id }));
    },
  };
}

/**
 * The document a `document_links` row names in a view; needs `link_ahead_refs` left-joined on
 * `ahead_id`. Matches documentLinkTargets precedence: doc: target, else link_ahead_refs (settled
 * then draft binding), else the key's fallback id only when no link_ahead_refs row exists.
 */
function linkTarget(draft: DraftId | null) {
  const fallback = sql`nullif(split_part(${documentLinks.linkKey}, ':', 3), '')::uuid`;
  const resolvedAhead = draft
    ? sql`coalesce(${linkAheadRefs.settledDocumentId}, nullif(${linkAheadRefs.draftBindings} ->> ${draft}, '')::uuid)`
    : sql`${linkAheadRefs.settledDocumentId}`;
  return sql<DocumentId | null>`case
    when ${documentLinks.targetDocumentId} is not null then ${documentLinks.targetDocumentId}
    when ${documentLinks.aheadId} is not null then
      case
        when ${linkAheadRefs.aheadId} is not null then ${resolvedAhead}
        else ${fallback}
      end
    else null
  end`;
}
