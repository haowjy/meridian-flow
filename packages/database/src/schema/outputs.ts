import type {
  OutputAccess,
  OutputCommentAnchor,
  OutputCommentStatus,
  OutputConfig,
  OutputKind,
  OutputTokenKind,
  PlaySessionKind,
  PlaySessionState,
  SpaceSnapshotManifest,
} from "@meridian/contracts/outputs";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt, idColumn, updatedAt } from "./_shared";
import { projects } from "./content";
import { users } from "./users";

export const outputTargets = pgTable(
  "output_targets",
  {
    id: idColumn(),
    spaceId: uuid("space_id")
      .$type<ProjectId>()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").$type<OutputKind>().notNull(),
    title: text("title").notNull(),
    slug: text("slug"),
    access: text("access").$type<OutputAccess>().notNull(),
    includeNodeIds: jsonb("include_node_ids").$type<string[]>().notNull(),
    publishedSnapshotId: uuid("published_snapshot_id"),
    config: jsonb("config").$type<OutputConfig>().notNull(),
    createdBy: uuid("created_by")
      .$type<UserId>()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (table) => [
    index("output_targets_space").on(table.spaceId),
    index("output_targets_published_snapshot")
      .on(table.publishedSnapshotId)
      .where(sql`${table.publishedSnapshotId} IS NOT NULL`),
    uniqueIndex("output_targets_active_slug")
      .on(table.slug)
      .where(sql`${table.slug} IS NOT NULL AND ${table.revokedAt} IS NULL`),
  ],
);

export const outputTokens = pgTable(
  "output_tokens",
  {
    id: idColumn(),
    outputTargetId: uuid("output_target_id")
      .notNull()
      .references(() => outputTargets.id, { onDelete: "cascade" }),
    kind: text("kind").$type<OutputTokenKind>().notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    label: text("label").notNull(),
    email: text("email"),
    createdBy: uuid("created_by")
      .$type<UserId>()
      .notNull()
      .references(() => users.id),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [index("output_tokens_target").on(table.outputTargetId)],
);

export const spaceSnapshots = pgTable(
  "space_snapshots",
  {
    id: idColumn(),
    spaceId: uuid("space_id")
      .$type<ProjectId>()
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    outputTargetId: uuid("output_target_id")
      .notNull()
      .references(() => outputTargets.id, { onDelete: "cascade" }),
    versionNumber: integer("version_number").notNull(),
    createdBy: uuid("created_by")
      .$type<UserId>()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    manifest: jsonb("manifest").$type<SpaceSnapshotManifest>().notNull(),
  },
  (table) => [
    unique("space_snapshots_target_version").on(table.outputTargetId, table.versionNumber),
    index("space_snapshots_space").on(table.spaceId),
  ],
);

export const spaceSnapshotItems = pgTable(
  "space_snapshot_items",
  {
    id: idColumn(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => spaceSnapshots.id, { onDelete: "cascade" }),
    itemKey: text("item_key").notNull(),
    kind: text("kind").$type<"document" | "asset">().notNull(),
    sourceSpaceId: uuid("source_space_id").$type<ProjectId>().notNull(),
    sourceDocumentId: uuid("source_document_id").$type<DocumentId>(),
    nodeId: text("node_id").notNull(),
    title: text("title").notNull(),
    markdown: text("markdown"),
    filetype: text("filetype"),
    storageKey: text("storage_key"),
    mime: text("mime"),
    size: integer("size"),
    orderIndex: integer("order_index").notNull(),
  },
  (table) => [
    unique("space_snapshot_items_key").on(table.snapshotId, table.itemKey),
    index("space_snapshot_items_order").on(table.snapshotId, table.orderIndex),
  ],
);

export const playSessions = pgTable(
  "play_sessions",
  {
    id: idColumn(),
    outputTargetId: uuid("output_target_id")
      .notNull()
      .references(() => outputTargets.id, { onDelete: "cascade" }),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => spaceSnapshots.id, { onDelete: "cascade" }),
    kind: text("kind").$type<PlaySessionKind>().notNull(),
    playerUserId: uuid("player_user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    playerTokenHash: text("player_token_hash").unique(),
    state: jsonb("state").$type<PlaySessionState>().default({}).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check("play_sessions_kind_valid", sql`${table.kind} IN ('web-game', 'roleplay')`),
    check(
      "play_sessions_guest_token_valid",
      sql`${table.playerTokenHash} IS NULL OR (${table.playerUserId} IS NULL AND ${table.kind} = 'web-game')`,
    ),
    index("play_sessions_target").on(table.outputTargetId),
    index("play_sessions_snapshot").on(table.snapshotId),
    index("play_sessions_player")
      .on(table.playerUserId)
      .where(sql`${table.playerUserId} IS NOT NULL`),
  ],
);

export const outputComments = pgTable(
  "output_comments",
  {
    id: idColumn(),
    outputTargetId: uuid("output_target_id")
      .notNull()
      .references(() => outputTargets.id, { onDelete: "cascade" }),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => spaceSnapshots.id, { onDelete: "cascade" }),
    itemKey: text("item_key").notNull(),
    sourceDocumentId: uuid("source_document_id").$type<DocumentId>(),
    parentId: uuid("parent_id").references((): AnyPgColumn => outputComments.id),
    authorUserId: uuid("author_user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    anchor: jsonb("anchor").$type<OutputCommentAnchor>().notNull(),
    body: text("body").notNull(),
    status: text("status").$type<OutputCommentStatus>().notNull().default("open"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    index("output_comments_target_created").on(table.outputTargetId, table.createdAt),
    index("output_comments_snapshot_created").on(table.snapshotId, table.createdAt),
  ],
);
