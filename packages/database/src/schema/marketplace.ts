import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, idColumn, updatedAt } from "./_shared";
import { packageTrees } from "./package-store";

export type MarketplaceItemSummary = {
  kind: "agent" | "skill";
  name: string;
  description: string;
};

export const marketplacePackages = pgTable(
  "marketplace_packages",
  {
    id: idColumn(),
    slug: text("slug").notNull().unique(),
    // Lowercase package address without a scheme; the import URL is `https://${canonicalId}`.
    canonicalId: text("canonical_id").notNull().unique(),
    title: text("title").notNull(),
    summary: text("summary").notNull(),
    description: text("description").notNull().default(""),
    category: text("category").notNull(),
    authorName: text("author_name").notNull(),
    listed: boolean("listed").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(100),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("marketplace_packages_slug_shape", sql`${table.slug} ~ '^[a-z0-9][a-z0-9-]{0,63}$'`),
    index("marketplace_packages_discover_idx")
      .on(table.sortOrder, table.title)
      .where(sql`${table.listed} = true AND ${table.archivedAt} IS NULL`),
  ],
);

export const marketplacePackageVersions = pgTable(
  "marketplace_package_versions",
  {
    id: idColumn(),
    packageId: uuid("package_id")
      .notNull()
      .references(() => marketplacePackages.id, { onDelete: "restrict" }),
    version: text("version").notNull(),
    // A 40-hex commit for github.com/* packages, the 64-hex tree digest for Flow-hosted ones.
    revision: text("revision").notNull(),
    treeDigest: text("tree_digest")
      .notNull()
      .references(() => packageTrees.digest, { onDelete: "restrict" }),
    itemsSummary: jsonb("items_summary").$type<MarketplaceItemSummary[]>().notNull(),
    releaseNotes: text("release_notes").notNull().default(""),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    yankedAt: timestamp("yanked_at", { withTimezone: true }),
  },
  (table) => [
    unique("marketplace_package_versions_package_version").on(table.packageId, table.version),
    index("marketplace_package_versions_pkg_rev_idx").on(table.packageId, table.revision),
    check(
      "marketplace_package_versions_revision_shape",
      sql`${table.revision} ~ '^[0-9a-f]{40}$' OR ${table.revision} ~ '^[0-9a-f]{64}$'`,
    ),
  ],
);
