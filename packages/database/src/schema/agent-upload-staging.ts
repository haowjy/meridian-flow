import { index, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { byteaColumn } from "./_shared";
import { users } from "./users";

export const agentUploadStaging = pgTable(
  "agent_upload_staging",
  {
    accountId: uuid("account_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    digest: text("digest").notNull(),
    bytes: byteaColumn("bytes").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (row) => [
    primaryKey({ columns: [row.accountId, row.digest] }),
    index("agent_upload_staging_expiry").on(row.expiresAt),
  ],
);
