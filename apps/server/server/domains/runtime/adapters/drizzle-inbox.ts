import type { ThreadId } from "@meridian/contracts/runtime";
import type { MessageIntent, MessageProvenance } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, asc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../shared/drizzle-transaction.js";
import type { DeliveryStore } from "../loop/delivery/delivery-ports.js";
import type { InboxMessage, MessageBody } from "../loop/ports.js";
import { workContextRefreshPublisher } from "../loop/work-context-refresh.js";
import {
  answerRunState,
  markRunStateChanged,
  publishRunState,
  recordUsageTransition,
} from "./drizzle-run-state.js";

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : value;
}

export type RawInboxMessageRow = {
  id: string;
  thread_id: string;
  seq: number;
  intent: string;
  provenance: unknown;
  body: unknown;
  idempotency_key: string;
  enqueued_at: string;
  delivered_at: string | null;
};

export const pendingInboxMessagesJsonSql = sql`COALESCE(
  (
    SELECT json_agg(
      json_build_object(
        'id', m.id,
        'thread_id', m.thread_id,
        'seq', m.seq,
        'intent', m.intent,
        'provenance', m.provenance,
        'body', m.body,
        'idempotency_key', m.idempotency_key,
        'enqueued_at', m.enqueued_at,
        'delivered_at', m.delivered_at
      )
      ORDER BY m.seq ASC
    )
    FROM thread_inbox_messages m
    WHERE m.thread_id = t.id AND m.delivered_at IS NULL
  ),
  '[]'::json
)`;

export function mapInboxMessageRow(row: RawInboxMessageRow): InboxMessage {
  return {
    id: row.id,
    threadId: row.thread_id as ThreadId,
    seq: Number(row.seq),
    intent: row.intent as MessageIntent,
    provenance: row.provenance as MessageProvenance,
    body: row.body as MessageBody,
    idempotencyKey: row.idempotency_key,
    enqueuedAt: new Date(row.enqueued_at).toISOString(),
    deliveredAt: row.delivered_at ? new Date(row.delivered_at).toISOString() : null,
  };
}

export function toInboxMessage(row: typeof schema.threadInboxMessages.$inferSelect): InboxMessage {
  return {
    id: row.id,
    threadId: row.threadId as ThreadId,
    seq: row.seq,
    intent: row.intent as MessageIntent,
    provenance: row.provenance as unknown as MessageProvenance,
    body: row.body as unknown as MessageBody,
    idempotencyKey: row.idempotencyKey,
    enqueuedAt: toIso(row.enqueuedAt),
    deliveredAt: row.deliveredAt ? toIso(row.deliveredAt) : null,
  };
}

function isWorkContextNotice(body: unknown): boolean {
  return (body as { kind?: string } | null)?.kind === "work_context_refresh";
}

export function createDrizzleInbox(db: DrizzleDatabase): DeliveryStore {
  const db_ = () => currentDrizzleDb(db);

  async function selectPending(threadId: ThreadId): Promise<InboxMessage[]> {
    const rows = await db_()
      .select()
      .from(schema.threadInboxMessages)
      .where(
        and(
          eq(schema.threadInboxMessages.threadId, threadId),
          isNull(schema.threadInboxMessages.deliveredAt),
        ),
      )
      .orderBy(asc(schema.threadInboxMessages.seq));
    return rows.map(toInboxMessage);
  }

  return {
    markRunStateChanged,
    async publishRunState(threadId) {
      return (await publishRunState(threadId)).version;
    },
    answerRunState,
    async setBlockedReason(threadId, reason) {
      const [before] = await db_()
        .select({ reason: schema.threads.inboxBlockedReason })
        .from(schema.threads)
        .where(eq(schema.threads.id, threadId))
        .limit(1);
      const changed = await db_()
        .update(schema.threads)
        .set({ inboxBlockedReason: reason })
        .where(
          and(
            eq(schema.threads.id, threadId),
            sql`${schema.threads.inboxBlockedReason} IS DISTINCT FROM ${reason}`,
          ),
        )
        .returning({ id: schema.threads.id });
      if (changed.length > 0) {
        markRunStateChanged(threadId);
        await recordUsageTransition(threadId, before?.reason ?? null, reason);
      }
    },
    async workNoticeTargets(workId) {
      const rows = await db_()
        .select({ threadId: schema.threadWorks.threadId })
        .from(schema.threadWorks)
        .where(and(eq(schema.threadWorks.workId, workId), eq(schema.threadWorks.isPrimary, true)))
        .orderBy(asc(schema.threadWorks.threadId));
      return rows.map(({ threadId }) => threadId as ThreadId);
    },
    async spaceNoticeTargets(spaceId) {
      const rows = await db_()
        .select({ threadId: schema.threads.id })
        .from(schema.threads)
        .where(
          and(
            eq(schema.threads.projectId, spaceId),
            isNull(schema.threads.deletedAt),
            isNotNull(schema.threads.initialPromptBakeId),
          ),
        )
        .orderBy(asc(schema.threads.id));
      return rows.map(({ threadId }) => threadId as ThreadId);
    },
    async canMaterializeWork(threadId) {
      const rows = await db_()
        .select({ id: schema.threads.id })
        .from(schema.threads)
        .innerJoin(schema.projects, eq(schema.projects.id, schema.threads.projectId))
        .where(
          and(
            eq(schema.threads.id, threadId),
            isNull(schema.threads.deletedAt),
            isNull(schema.projects.deletedAt),
          ),
        )
        .for("no key update", { of: schema.threads });
      return rows.length > 0;
    },
    async pendingWorkThreads(limit, afterThreadId) {
      const rows = await db_()
        .select({ id: schema.threadInboxMessages.threadId })
        .from(schema.threadInboxMessages)
        .innerJoin(schema.threads, eq(schema.threads.id, schema.threadInboxMessages.threadId))
        .innerJoin(schema.projects, eq(schema.projects.id, schema.threads.projectId))
        .where(
          and(
            isNull(schema.threads.deletedAt),
            isNull(schema.projects.deletedAt),
            sql`${schema.threadInboxMessages.body}->>'kind' = 'work_context_refresh'`,
            isNull(schema.threadInboxMessages.deliveredAt),
            afterThreadId ? gt(schema.threadInboxMessages.threadId, afterThreadId) : undefined,
          ),
        )
        .groupBy(schema.threadInboxMessages.threadId)
        .orderBy(asc(schema.threadInboxMessages.threadId))
        .limit(limit);
      return rows.map(({ id }) => id as ThreadId);
    },
    async findMessage(id) {
      const [row] = await db_()
        .select()
        .from(schema.threadInboxMessages)
        .where(eq(schema.threadInboxMessages.id, id))
        .limit(1);
      return row ? toInboxMessage(row) : null;
    },
    async enqueue(draft) {
      const [inserted] = await db_()
        .insert(schema.threadInboxMessages)
        .values({
          ...(draft.id !== undefined ? { id: draft.id } : {}),
          threadId: draft.threadId,
          intent: draft.intent,
          provenance: draft.provenance,
          body: draft.body,
          idempotencyKey: draft.idempotencyKey,
        })
        .onConflictDoNothing({
          target: [schema.threadInboxMessages.threadId, schema.threadInboxMessages.idempotencyKey],
        })
        .returning();
      if (inserted) {
        if (!isWorkContextNotice(inserted.body)) markRunStateChanged(draft.threadId);
        return toInboxMessage(inserted);
      }

      const [existing] = await db_()
        .select()
        .from(schema.threadInboxMessages)
        .where(
          and(
            eq(schema.threadInboxMessages.threadId, draft.threadId),
            eq(schema.threadInboxMessages.idempotencyKey, draft.idempotencyKey),
          ),
        )
        .limit(1);
      if (!existing) {
        throw new Error(`DeliveryStore enqueue lost its row: ${draft.idempotencyKey}`);
      }
      return toInboxMessage(existing);
    },

    async selectPending(threadId) {
      return selectPending(threadId);
    },

    async readPendingProjection(threadId) {
      const [row] = await db_().execute<{
        blocked_reason: "credits_exhausted" | null;
        turn_id: string | null;
        message_ids: string[] | null;
        has_open_ask: boolean;
        messages: RawInboxMessageRow[];
      }>(sql`
        SELECT
          t.inbox_blocked_reason AS blocked_reason,
          l.turn_id::text AS turn_id,
          l.adopted_message_ids AS message_ids,
          EXISTS (
            SELECT 1 FROM asks a
            WHERE a.thread_id = t.id AND a.status = 'open'
          ) AS has_open_ask,
          ${pendingInboxMessagesJsonSql} AS messages
        FROM threads t
        LEFT JOIN thread_run_leases l
          ON l.thread_id = t.id AND l.expires_at > NOW()
        WHERE t.id = ${threadId}::uuid
        LIMIT 1
      `);
      if (!row) {
        return { messages: [], run: null, hasOpenAsk: false };
      }
      const messages = row.messages.map(mapInboxMessageRow);
      const hasMessages = messages.length > 0;
      return {
        ...(hasMessages && row.blocked_reason ? { blocked: { reason: row.blocked_reason } } : {}),
        messages,
        run:
          hasMessages && row.turn_id !== null && row.turn_id !== undefined
            ? {
                turnId: row.turn_id as import("@meridian/contracts/runtime").TurnId,
                messageIds: row.message_ids ?? [],
              }
            : hasMessages
              ? { turnId: null, messageIds: [] }
              : null,
        hasOpenAsk: Boolean(row.has_open_ask),
      };
    },

    async ack(threadId, ids, byTurnId = null, options) {
      if (ids.length === 0) return [];
      const handedBackBy = options?.handedBackBy;
      const rows = await db_()
        .update(schema.threadInboxMessages)
        .set({
          deliveredAt: new Date(),
          deliveredByTurnId: handedBackBy
            ? null
            : sql`CASE WHEN ${schema.threadInboxMessages.intent} = 'message' THEN ${byTurnId}::uuid ELSE NULL END`,
          ...(handedBackBy ? { handedBackBy } : {}),
        })
        .where(
          and(
            eq(schema.threadInboxMessages.threadId, threadId),
            inArray(schema.threadInboxMessages.id, ids),
            isNull(schema.threadInboxMessages.deliveredAt),
            handedBackBy ? eq(schema.threadInboxMessages.intent, "message") : undefined,
          ),
        )
        .returning({
          id: schema.threadInboxMessages.id,
          intent: schema.threadInboxMessages.intent,
          seq: schema.threadInboxMessages.seq,
          body: schema.threadInboxMessages.body,
        });
      if (rows.some((row) => !isWorkContextNotice(row.body))) markRunStateChanged(threadId);
      return rows
        .filter((row) => row.intent === "message")
        .sort((left, right) => left.seq - right.seq)
        .map((row) => row.id);
    },

    async pendingMessageThreads(limit, afterThreadId) {
      const rows = await db_()
        .select({ threadId: schema.threadInboxMessages.threadId })
        .from(schema.threadInboxMessages)
        .where(
          and(
            inArray(schema.threadInboxMessages.intent, ["message", "control"]),
            sql`${schema.threadInboxMessages.body}->>'kind' is distinct from 'write_mode'`,
            sql`NOT EXISTS (
              SELECT 1 FROM ${schema.asks}
              WHERE ${schema.asks.threadId} = ${schema.threadInboxMessages.threadId}
                AND ${schema.asks.status} = 'open'
            )`,
            afterThreadId ? gt(schema.threadInboxMessages.threadId, afterThreadId) : undefined,
            isNull(schema.threadInboxMessages.deliveredAt),
          ),
        )
        .groupBy(schema.threadInboxMessages.threadId)
        .orderBy(asc(schema.threadInboxMessages.threadId))
        .limit(limit);
      return rows.map((row) => row.threadId as ThreadId);
    },
  };
}

export function createDrizzleWorkContextRefreshPublisher(
  db: DrizzleDatabase,
  onEnqueued?: () => void,
) {
  return workContextRefreshPublisher(createDrizzleInbox(db), onEnqueued);
}
