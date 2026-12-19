import { index, integer, pgTable, primaryKey, text, timestamp, unique } from "drizzle-orm/pg-core";

/**
 * Every slug Flow ever issued. Nothing deletes from it: a slug names its target forever, so it is
 * never freed for anything else. `scope` is `space` for Space slugs (Flow-wide); a per-Space alias
 * would use the Space's id as its scope. `target` has no foreign key: a hard-deleted Space's slugs
 * stay and reach nothing.
 */
export const issuedSlugs = pgTable(
  "issued_slugs",
  {
    scope: text("scope").notNull(),
    slug: text("slug").notNull(),
    base: text("base").notNull(),
    suffix: integer("suffix").notNull(),
    target: text("target").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.slug] }),
    unique("issued_slugs_target_base").on(table.scope, table.target, table.base),
    index("issued_slugs_base_suffix").on(table.scope, table.base, table.suffix),
  ],
);
