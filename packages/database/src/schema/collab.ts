import type {
  CommandId,
  DocumentId,
  ProjectId,
  ThreadId,
  UserId,
  WorkId,
} from "@meridian/contracts";
import type { CommandKind, CommandOutcome } from "@meridian/contracts/commands";
import type { JsonValue } from "@meridian/contracts/threads";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { byteaColumn, createdAt } from "./_shared";
import { threads } from "./agent-threads";
import { documents, projects, works } from "./content";
import { users } from "./users";

export const pendingNotices = pgTable(
  "pending_notices",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    kind: text("kind").notNull(),
    threadId: uuid("thread_id")
      .$type<ThreadId>()
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    message: text("message").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("pending_notices_thread").on(table.threadId, table.createdAt, table.id)],
);

export const agentEditWidCounters = pgTable(
  "agent_edit_wid_counters",
  {
    documentId: uuid("document_id").$type<DocumentId>().notNull(),
    threadId: uuid("thread_id").$type<ThreadId>().notNull(),
    nextWid: integer("next_wid").notNull(),
  },
  (table) => [primaryKey({ columns: [table.documentId, table.threadId] })],
);

export const treeLists = pgTable(
  "tree_lists",
  {
    id: uuid("id").$type<DocumentId>().primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .$type<ProjectId>()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "cascade" }),
    workId: uuid("work_id")
      .$type<WorkId>()
      .references(() => works.id, { onDelete: "cascade" }),
    rootThreadId: uuid("root_thread_id").$type<ThreadId>(),
  },
  (table) => [
    uniqueIndex("tree_lists_project")
      .on(table.projectId)
      .where(sql`${table.projectId} IS NOT NULL`),
    uniqueIndex("tree_lists_user").on(table.userId).where(sql`${table.userId} IS NOT NULL`),
    uniqueIndex("tree_lists_work").on(table.workId).where(sql`${table.workId} IS NOT NULL`),
    uniqueIndex("tree_lists_lineage")
      .on(table.rootThreadId)
      .where(sql`${table.rootThreadId} IS NOT NULL`),
    check(
      "tree_lists_one_owner",
      sql`num_nonnulls(${table.projectId}, ${table.userId}, ${table.workId}, ${table.rootThreadId}) = 1`,
    ),
  ],
);

export const documentBlockRooms = pgTable(
  "document_block_rooms",
  {
    roomId: bigint("room_id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    documentId: uuid("document_id")
      .$type<DocumentId>()
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    blockOrder: text("block_order").array().notNull(),
    wordCount: integer("word_count").notNull(),
    properties: jsonb("properties").$type<Record<string, JsonValue>>(),
    documentHash: byteaColumn("document_hash").notNull(),
    cutContentSeq: bigint("cut_content_seq", { mode: "bigint" }).notNull(),
    cutLocationVersion: bigint("cut_location_version", { mode: "bigint" }).notNull(),
    extractorVersion: integer("extractor_version").notNull(),
  },
  (table) => [uniqueIndex("document_block_rooms_document").on(table.documentId)],
);

export const documentBlocks = pgTable(
  "document_blocks",
  {
    roomId: bigint("room_id", { mode: "number" })
      .notNull()
      .references(() => documentBlockRooms.roomId, { onDelete: "cascade" }),
    blockId: text("block_id").notNull(),
    text: text("text").notNull(),
    contentHash: byteaColumn("content_hash").notNull(),
  },
  (table) => [primaryKey({ columns: [table.roomId, table.blockId] })],
);

export const commands = pgTable(
  "commands",
  {
    id: uuid("id").$type<CommandId>().primaryKey(),
    kind: text("kind").$type<CommandKind>().notNull(),
    accountId: uuid("account_id")
      .$type<UserId>()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").$type<ProjectId>(),
    threadId: uuid("thread_id").$type<ThreadId>(),
    requestDigest: text("request_digest"),
    outcome: jsonb("outcome").$type<CommandOutcome>().notNull(),
    reversal: jsonb("reversal"),
    createdAt: createdAt(),
  },
  (table) => [
    index("commands_thread").on(table.threadId).where(sql`${table.threadId} IS NOT NULL`),
    index("commands_undo_origin")
      .on(table.accountId, table.kind, sql`(${table.outcome}->'result'->>'undid')`)
      .where(sql`${table.outcome}->'result'->>'undid' IS NOT NULL`),
  ],
);
