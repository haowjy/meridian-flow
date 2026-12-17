import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { createdAt } from "./_shared";

export type StoredTreeFile = { path: string; sha256: string; size: number };

export type StoredDroppedEntry = {
  path: string;
  reason: "link" | "too-large" | "unstable-path" | "non-text";
};

// Rows here and their archives are permanent: nothing deletes a tree that another row points at.
export const packageTrees = pgTable(
  "package_trees",
  {
    digest: text("digest").primaryKey(),
    files: jsonb("files").$type<StoredTreeFile[]>().notNull(),
    dropped: jsonb("dropped").$type<StoredDroppedEntry[]>().notNull().default(sql`'[]'::jsonb`),
    fileCount: integer("file_count").notNull(),
    totalBytes: bigint("total_bytes", { mode: "number" }).notNull(),
    archiveBytes: integer("archive_bytes").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    check("package_trees_digest_hex", sql`${table.digest} ~ '^[0-9a-f]{64}$'`),
    check("package_trees_file_count_nonnegative", sql`${table.fileCount} >= 0`),
    check("package_trees_total_bytes_nonnegative", sql`${table.totalBytes} >= 0`),
    check("package_trees_archive_bytes_nonnegative", sql`${table.archiveBytes} >= 0`),
  ],
);

export const packageSourceTrees = pgTable(
  "package_source_trees",
  {
    sourceKind: text("source_kind").notNull(),
    sourceKey: text("source_key").notNull(),
    revision: text("revision").notNull(),
    subpath: text("subpath").notNull().default(""),
    treeDigest: text("tree_digest")
      .notNull()
      .references(() => packageTrees.digest, { onDelete: "restrict" }),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({
      columns: [table.sourceKind, table.sourceKey, table.revision, table.subpath],
    }),
    index("package_source_trees_tree_digest_idx").on(table.treeDigest),
    check("package_source_trees_source_kind_present", sql`${table.sourceKind} <> ''`),
    check("package_source_trees_source_key_present", sql`${table.sourceKey} <> ''`),
    check("package_source_trees_revision_present", sql`${table.revision} <> ''`),
  ],
);
