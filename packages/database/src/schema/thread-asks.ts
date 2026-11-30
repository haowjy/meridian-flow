import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  AskContinuationState,
  AskResolution,
  AskStatus,
  AskToolCall,
  QuestionAskPayload,
} from "@meridian/contracts/threads";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { createdAt } from "./_shared";
import { threads, turns } from "./agent-threads";
import { projects } from "./content";

export const asks = pgTable(
  "asks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    threadId: uuid("thread_id")
      .$type<ThreadId>()
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    askingTurnId: uuid("asking_turn_id").$type<TurnId>().notNull(),
    executionId: uuid("execution_id").notNull(),
    toolCalls: jsonb("tool_calls").$type<AskToolCall[]>().notNull(),
    payload: jsonb("payload").$type<QuestionAskPayload>().notNull(),
    status: text("status").$type<AskStatus>().notNull().default("pending"),
    resolution: jsonb("resolution").$type<AskResolution>(),
    submissionId: text("submission_id"),
    continuation: text("continuation").$type<AskContinuationState>(),
    continuationTurnId: uuid("continuation_turn_id").$type<TurnId>(),
    createdAt: createdAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      columns: [table.threadId, table.askingTurnId],
      foreignColumns: [turns.threadId, turns.id],
      name: "asks_asking_turn_fk",
    }).onDelete("cascade"),
    index("asks_thread_created").on(table.threadId, table.createdAt, table.id),
    // Lock live asks and owed continuations before the thread lock; this index preserves that lock order
    index("asks_held_by_thread")
      .on(table.threadId)
      .where(sql`${table.status} IN ('pending', 'open') OR ${table.continuation} = 'pending'`),
    uniqueIndex("asks_one_live_per_thread")
      .on(table.threadId)
      .where(sql`${table.status} IN ('pending', 'open')`),
    check(
      "asks_status_valid",
      sql`${table.status} IN ('pending', 'open', 'answered', 'cancelled')`,
    ),
    check(
      "asks_resolution_coherent",
      sql`(${table.status} IN ('pending', 'open') AND ${table.resolution} IS NULL AND ${table.resolvedAt} IS NULL) OR (${table.status} IN ('answered', 'cancelled') AND ${table.resolution} IS NOT NULL AND ${table.resolvedAt} IS NOT NULL)`,
    ),
  ],
);
