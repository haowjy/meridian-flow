import { sql } from "drizzle-orm";
import { boolean, check, pgTable, text } from "drizzle-orm/pg-core";
import { createdAt } from "./_shared";

// One row: a keyed digest of a fixed label under SECRETS_SEALING_KEY, never the key. It ties
// this database to its key so a restore and the saved key can be matched without the key.
export const secretsSealingKeyCheck = pgTable(
  "secrets_sealing_key_check",
  {
    singleton: boolean("singleton").primaryKey().default(true),
    checkValue: text("check_value").notNull(),
    createdAt: createdAt(),
  },
  (table) => [check("secrets_sealing_key_check_singleton", sql`${table.singleton}`)],
);
