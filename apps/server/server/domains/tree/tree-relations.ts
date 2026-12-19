/**
 * The two relations every reader of the tree composes: `visibleDocuments(view)` and
 * `visibleFolders(view)`, over `tree_nodes` (live) and `draft_tree_nodes` (a Work's view). The
 * rows are written only by the replay of the project's list (`adapters/tree-list-rows.ts`);
 * nothing here filters a hidden or tombstoned row, because there is none.
 *
 * A Work's view is the index-friendly union, not a left join: `tree_nodes` rows the Work has no
 * row for, then the Work's own rows. A path walk over it must step one level at a time with a
 * `LATERAL (... OFFSET 0)` subquery or a query per level; a recursive step that joins the
 * relation without it is planned as a hash join of the whole relation (measured in
 * `tree/.context/tree-list-store.md`).
 */
import type { DocumentId, DraftId, FolderId, TreeEntryKind, TreeListId } from "@meridian/contracts";
import type { JsonObject } from "@meridian/contracts/threads";
import { getTableColumns, type SQL, Subquery, sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { SelectionProxyHandler } from "drizzle-orm/selection-proxy";

export type TreeView = { kind: "live" } | { kind: "draft"; draftId: DraftId };
export const LIVE_TREE: TreeView = Object.freeze({ kind: "live" });

const visibleDocumentShape = pgTable("visible_documents", {
  id: uuid("id").$type<DocumentId>().notNull(),
  listId: uuid("list_id").$type<TreeListId>().notNull(),
  folderId: uuid("folder_id").$type<FolderId>(),
  name: text("name").notNull(),
  segment: text("segment").notNull(),
  extension: text("extension").notNull(),
  fileType: text("file_type").notNull(),
  kindInTree: text("kind_in_tree").$type<TreeEntryKind>().notNull(),
  storageUrl: text("storage_url"),
  mimeType: text("mime_type"),
  sizeBytes: bigint("size_bytes", { mode: "number" }),
  hasPreview: boolean("has_preview").notNull(),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  previewWidth: integer("preview_width"),
  previewHeight: integer("preview_height"),
  metadata: jsonb("metadata").$type<JsonObject>().notNull(),
  rank: text("rank").notNull(),
  locationVersion: bigint("location_version", { mode: "bigint" }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
});

const visibleFolderShape = pgTable("visible_folders", {
  id: uuid("id").$type<FolderId>().notNull(),
  listId: uuid("list_id").$type<TreeListId>().notNull(),
  parentId: uuid("parent_id").$type<FolderId>(),
  name: text("name").notNull(),
  segment: text("segment").notNull(),
  rank: text("rank").notNull(),
  locationVersion: bigint("location_version", { mode: "bigint" }).notNull(),
});

const visibleDocumentColumns = getTableColumns(visibleDocumentShape);
const visibleFolderColumns = getTableColumns(visibleFolderShape);

export type VisibleDocumentsSubquery = Subquery<
  "visible_documents",
  typeof visibleDocumentColumns
> &
  typeof visibleDocumentColumns;
export type VisibleFoldersSubquery = Subquery<"visible_folders", typeof visibleFolderColumns> &
  typeof visibleFolderColumns;

function subquery<TAlias extends string, TColumns extends Record<string, unknown>>(
  query: SQL,
  columns: TColumns,
  alias: TAlias,
): Subquery<TAlias, TColumns> & TColumns {
  return new Proxy(
    new Subquery(query, columns, alias),
    new SelectionProxyHandler({ alias, sqlAliasedBehavior: "alias", sqlBehavior: "error" }),
  ) as unknown as Subquery<TAlias, TColumns> & TColumns;
}

// Expand/contract fallback for stored-bytes-per-view (#2568): an old server running during a
// rolling deploy writes stored bytes only to `documents`, leaving `tree_nodes.storage_url` NULL.
const storedColumns = (row: "t" | "b") =>
  sql.raw(
    `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.storage_url ELSE d.storage_url END AS storage_url, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.mime_type ELSE d.mime_type END AS mime_type, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.size_bytes ELSE d.size_bytes END AS size_bytes, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.has_preview ELSE d.has_preview END AS has_preview, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.image_width ELSE d.image_width END AS image_width, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.image_height ELSE d.image_height END AS image_height, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.preview_width ELSE d.preview_width END AS preview_width, ` +
      `CASE WHEN ${row}.storage_url IS NOT NULL THEN ${row}.preview_height ELSE d.preview_height END AS preview_height`,
  );
const documentTail = sql.raw("d.metadata, d.created_at, d.updated_at");

function documentsQuery(view: TreeView): SQL {
  const live = sql`SELECT t.id, t.list_id, t.parent_id AS folder_id, t.name, t.segment, t.extension,
      t.file_type, t.kind_in_tree, ${storedColumns("t")}, ${documentTail}, t.rank, t.location_version
    FROM tree_nodes t JOIN documents d ON d.id = t.id
    WHERE t.kind = 'document' AND t.trash_record IS NULL`;
  if (view.kind === "live") return live;
  const draft = sql`${view.draftId}`;
  return sql`${live} AND NOT EXISTS (
      SELECT 1 FROM draft_tree_nodes x WHERE x.draft_id = ${draft} AND x.id = t.id)
    UNION ALL
    SELECT b.id, b.list_id, b.parent_id AS folder_id, b.name, b.segment, b.extension,
      b.file_type, b.kind_in_tree, ${storedColumns("b")}, ${documentTail}, b.rank, coalesce(t.location_version, 0)
    FROM draft_tree_nodes b JOIN documents d ON d.id = b.id
      LEFT JOIN tree_nodes t ON t.id = b.id
    WHERE b.draft_id = ${draft} AND b.kind = 'document' AND NOT b.deleted`;
}

function foldersQuery(view: TreeView): SQL {
  const live = sql`SELECT t.id, t.list_id, t.parent_id, t.name, t.segment, t.rank, t.location_version
    FROM tree_nodes t WHERE t.kind = 'folder' AND t.trash_record IS NULL`;
  if (view.kind === "live") return live;
  const draft = sql`${view.draftId}`;
  return sql`${live} AND NOT EXISTS (
      SELECT 1 FROM draft_tree_nodes x WHERE x.draft_id = ${draft} AND x.id = t.id)
    UNION ALL
    SELECT b.id, b.list_id, b.parent_id, b.name, b.segment, b.rank, coalesce(t.location_version, 0)
    FROM draft_tree_nodes b LEFT JOIN tree_nodes t ON t.id = b.id
    WHERE b.draft_id = ${draft} AND b.kind = 'folder' AND NOT b.deleted`;
}

export function visibleDocuments(view: TreeView): VisibleDocumentsSubquery {
  return subquery(documentsQuery(view), visibleDocumentColumns, "visible_documents");
}

export function visibleFolders(view: TreeView): VisibleFoldersSubquery {
  return subquery(foldersQuery(view), visibleFolderColumns, "visible_folders");
}

export function visibleDocumentsSql(view: TreeView): SQL {
  return sql`(${documentsQuery(view)})`;
}

export function visibleFoldersSql(view: TreeView): SQL {
  return sql`(${foldersQuery(view)})`;
}

export function visibleDocumentFields(
  relation: VisibleDocumentsSubquery,
): typeof visibleDocumentColumns {
  return Object.fromEntries(
    Object.keys(visibleDocumentColumns).map((key) => [
      key,
      relation[key as keyof typeof visibleDocumentColumns],
    ]),
  ) as typeof visibleDocumentColumns;
}
