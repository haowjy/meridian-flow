import { usageFailure } from "@meridian/contracts/failures";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { MessageIntent, MessageProvenance, RunState } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  type DrizzleTransactionParticipant,
  enlistDrizzleTransactionParticipant,
  isInDrizzleTransaction,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import type { EventJournalWriter, FailureRecorder } from "../../threads/index.js";
import { cursorSeqForJournalHead, eventSeqForJournalEvent } from "../../threads/index.js";
import type { InboxMessage, MessageBody } from "../loop/ports.js";
import { projectRunState, type RunStateBody } from "../loop/run-state.js";

export type RunStatePublisher = {
  db: DrizzleDatabase;
  events: Pick<EventJournalWriter, "appendEvent"> & FailureRecorder;
};

type PublicationState = {
  locked: Set<ThreadId>;
  changed: Set<ThreadId>;
  flushed: boolean;
  publisher: RunStatePublisher | null;
};

function participant(
  publisher: RunStatePublisher | null,
): DrizzleTransactionParticipant<PublicationState> {
  return {
    key: PUBLICATION_KEY,
    create: () => ({ locked: new Set(), changed: new Set(), flushed: false, publisher }),
    fork: (parent) => ({
      locked: new Set(parent.locked),
      changed: new Set(parent.changed),
      flushed: parent.flushed,
      publisher: parent.publisher,
    }),
    merge: (_parent, child) => child,
    async beforeCommit(state) {
      for (const threadId of [...state.changed]) {
        await append(requirePublisher(state), threadId);
        state.changed.delete(threadId);
      }
      state.flushed = true;
    },
  };
}
const PUBLICATION_KEY = {};

const stateFor = (publisher: RunStatePublisher | null) =>
  enlistDrizzleTransactionParticipant(participant(publisher));

function requirePublisher(state: PublicationState): RunStatePublisher {
  if (!state.publisher) throw new Error("Run-state publication has no event writer");
  return state.publisher;
}

export function noteThreadLocked(threadId: ThreadId, publisher: RunStatePublisher | null) {
  const state = stateFor(publisher);
  state.locked.add(threadId);
  state.publisher ??= publisher;
}

export function markRunStateChanged(threadId: ThreadId) {
  const state = stateFor(null);
  if (!state.locked.has(threadId))
    throw new Error(`Run-state input written without the thread lock: ${threadId}`);
  if (state.flushed)
    throw new Error(`Run-state input written after its record was published: ${threadId}`);
  state.changed.add(threadId);
}

type RunStateMessageRow = {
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

type RunStateQueryRow = {
  mode: string;
  blocked_reason: string | null;
  next_seq: string;
  execution_id: string | null;
  turn_id: string | null;
  adopted_message_ids: string[] | null;
  execution_open: boolean;
  sent_through: string | number | null;
  messages: RunStateMessageRow[] | string;
};

function mapRunStateMessage(row: RunStateMessageRow): InboxMessage {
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

async function readRunStateWithHead(
  db: DrizzleDatabase,
  threadId: ThreadId,
): Promise<{ body: RunStateBody; nextSeq: bigint }> {
  const conn = currentDrizzleDb(db);
  const [row] = await conn.execute<RunStateQueryRow>(sql`
    SELECT
      t.ai_write_mode AS mode,
      t.inbox_blocked_reason AS blocked_reason,
      t.next_seq::text AS next_seq,
      l.execution_id,
      l.turn_id::text AS turn_id,
      l.adopted_message_ids,
      (
        l.execution_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM turns tr
          WHERE tr.thread_id = t.id AND tr.execution_id::text = l.execution_id
        )
      ) AS execution_open,
      (
        SELECT max(m.seq)
        FROM thread_inbox_messages m
        WHERE m.thread_id = t.id
          AND m.intent = 'message'
          AND m.provenance->>'kind' = 'writer'
      ) AS sent_through,
      COALESCE(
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
      ) AS messages
    FROM threads t
    LEFT JOIN thread_run_leases l ON l.thread_id = t.id
    WHERE t.id = ${threadId}::uuid
    LIMIT 1
  `);
  if (!row) throw new Error(`Thread not found: ${threadId}`);
  const rawMessages =
    typeof row.messages === "string"
      ? (JSON.parse(row.messages) as RunStateMessageRow[])
      : (row.messages ?? []);
  const lease =
    row.execution_id !== null
      ? {
          executionId: row.execution_id,
          turnId: row.turn_id,
          adoptedMessageIds: row.adopted_message_ids ?? [],
        }
      : null;
  return {
    body: projectRunState({
      messages: rawMessages.map(mapRunStateMessage),
      lease,
      executionOpen: Boolean(row.execution_open),
      sentThrough: Number(row.sent_through ?? 0),
      mode: row.mode as (typeof schema.threads.$inferSelect)["aiWriteMode"],
      blockedReason: row.blocked_reason as "credits_exhausted" | null,
    }),
    nextSeq: BigInt(row.next_seq),
  };
}

export async function readRunState(db: DrizzleDatabase, threadId: ThreadId): Promise<RunStateBody> {
  return (await readRunStateWithHead(db, threadId)).body;
}

async function append(publisher: RunStatePublisher, threadId: ThreadId) {
  const runState = await readRunState(publisher.db, threadId);
  const journalSeq = await publisher.events.appendEvent(threadId, {
    type: "run_state.changed",
    threadId,
    runState,
  });
  return { ...runState, version: eventSeqForJournalEvent(journalSeq, 0).toString() };
}

function lockedState(threadId: ThreadId) {
  const state = stateFor(null);
  if (!state.locked.has(threadId))
    throw new Error(`Run state read without the thread lock: ${threadId}`);
  return state;
}

export async function publishRunState(threadId: ThreadId) {
  const state = lockedState(threadId);
  const record = await append(requirePublisher(state), threadId);
  state.changed.delete(threadId);
  return record;
}

export async function answerRunState(threadId: ThreadId) {
  const state = lockedState(threadId);
  if (state.changed.has(threadId)) return publishRunState(threadId);
  return readRunStateAtHead(requirePublisher(state).db, threadId);
}

export async function readRunStateAtHead(
  db: DrizzleDatabase,
  threadId: ThreadId,
): Promise<RunState> {
  const read = async () => {
    const { body, nextSeq } = await readRunStateWithHead(db, threadId);
    return { ...body, version: cursorSeqForJournalHead(nextSeq).toString() };
  };
  return isInDrizzleTransaction() ? read() : runInRootDrizzleReadSnapshot(db, read);
}

export async function recordUsageTransition(
  threadId: ThreadId,
  was: "credits_exhausted" | null,
  now: "credits_exhausted" | null,
) {
  const publisher = lockedState(threadId).publisher;
  if (!publisher || (was === null) === (now === null)) return;
  const [row] = await currentDrizzleDb(publisher.db)
    .select({ seq: sql<string | null>`max(${schema.eventJournal.seq})` })
    .from(schema.eventJournal)
    .where(
      and(
        eq(schema.eventJournal.threadId, threadId),
        eq(schema.eventJournal.eventType, "run_state.changed"),
        sql`${schema.eventJournal.payload}->'runState'->>'blocked' IS NULL`,
      ),
    );
  const base = {
    occurrenceId: `usage:${threadId}:${row?.seq ?? "0"}`,
    threadId,
    failure: usageFailure(now ?? was ?? "credits_exhausted"),
  };
  publisher.events.recordFailure(
    now
      ? { ...base, phase: "recorded" }
      : {
          ...base,
          phase: "ended",
          end: "resolved",
          failure: { ...base.failure, actionable: false },
        },
  );
}
