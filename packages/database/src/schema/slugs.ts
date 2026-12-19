import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// C collation makes byte-order prefix scans (`slug >= base AND slug < base || '.'`) use
// the primary key regardless of the database's locale.
const cText = customType<{ data: string }>({
  dataType() {
    return 'text COLLATE "C"';
  },
});

/**
 * URL slugs, scoped (`space` is Flow-wide; a per-Space slug uses the Space's id as its scope).
 * A slug is taken while `current` is true; an old slug (`current = false`) redirects until
 * another holder takes it over. `target` has no foreign key: a deleted holder's row has
 * `current = false` so its slug can be taken.
 */
export const slugs = pgTable(
  "slugs",
  {
    scope: text("scope").notNull(),
    slug: cText("slug").notNull(),
    base: text("base").notNull(),
    target: text("target").notNull(),
    current: boolean("current").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.slug] }),
    uniqueIndex("slugs_current_target").on(table.scope, table.target).where(sql`${table.current}`),
    index("slugs_target_base").on(table.scope, table.target, table.base),
  ],
);

/**
 * Every outside chat handle `space open` issued (`ashen-vale/c14`, or `ashen-vale~2/c14` after a
 * takeover). Never deleted or updated: resolution looks up the whole handle here so a slug
 * changing hands never moves an existing chat's handle. `thread_id` has no foreign key.
 */
export const outsideHandles = pgTable("outside_handles", {
  handle: text("handle").primaryKey(),
  threadId: uuid("thread_id").notNull(),
  issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
});
