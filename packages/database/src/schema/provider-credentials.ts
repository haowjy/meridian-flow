import type { UserId } from "@meridian/contracts";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialKind,
  ProviderCredentialMetadata,
  ProviderCredentialStatus,
  ProviderRoute,
} from "@meridian/contracts/providers";
import { sql } from "drizzle-orm";
import {
  check,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, idColumn, updatedAt } from "./_shared";
import { users } from "./users";

// API keys are AES-256-GCM ciphertext under a domain-separated subkey of MCP_TOKEN_KEY and never returned to the app.
export const providerCredentials = pgTable(
  "provider_credentials",
  {
    id: idColumn<ProviderCredentialId>(),
    userId: uuid("user_id")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<AiProviderId>().notNull(),
    kind: text("kind").$type<ProviderCredentialKind>().notNull(),
    version: integer("version").notNull().default(1),
    ciphertext: text("ciphertext"),
    keyHint: text("key_hint"),
    metadata: jsonb("metadata").$type<ProviderCredentialMetadata>(),
    status: text("status").$type<ProviderCredentialStatus>().notNull(),
    statusReason: text("status_reason"),
    checkedAt: timestamp("checked_at", { withTimezone: true }),
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedFromRoute: text("removed_from_route").$type<ProviderRoute>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("provider_credentials_user_provider_kind").on(
      table.userId,
      table.provider,
      table.kind,
    ),
    check("provider_credentials_kind_valid", sql`${table.kind} IN ('api_key')`),
    check("provider_credentials_ciphertext_not_null", sql`${table.ciphertext} IS NOT NULL`),
    check(
      "provider_credentials_status_valid",
      sql`${table.status} IN ('unchecked', 'accepted', 'invalid', 'error')`,
    ),
    check(
      "provider_credentials_removed_from_route_valid",
      sql`${table.removedFromRoute} IS NULL OR ${table.removedFromRoute} IN ('flow', 'api_key')`,
    ),
  ],
);

export const providerRouting = pgTable(
  "provider_routing",
  {
    userId: uuid("user_id")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").$type<AiProviderId>().notNull(),
    route: text("route").$type<ProviderRoute>().notNull().default("flow"),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.provider] }),
    check("provider_routing_route_valid", sql`${table.route} IN ('flow', 'api_key')`),
  ],
);
