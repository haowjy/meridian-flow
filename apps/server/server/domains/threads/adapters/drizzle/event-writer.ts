import type { ThreadId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  type DrizzleDb,
} from "../../../../shared/drizzle-transaction.js";
import { deriveJournalTurnId } from "../../domain/journal-turn-id.js";
import {
  type EventJournalWriter,
  JOURNAL_ONLY_EVENT_TYPES,
  type JournalEventEnvelope,
  REPLY_FINISHED_EVENT_TYPES,
} from "../../ports/event-journal.js";

async function pruneFinishedReplyTransportRows(
  db: DrizzleDb,
  threadId: ThreadId,
  firstFinishedSeq: bigint,
): Promise<void> {
  const [previousFinished] = await db
    .select({ seq: schema.eventJournal.seq })
    .from(schema.eventJournal)
    .where(
      and(
        eq(schema.eventJournal.threadId, threadId),
        lt(schema.eventJournal.seq, firstFinishedSeq),
        inArray(schema.eventJournal.eventType, [...REPLY_FINISHED_EVENT_TYPES]),
      ),
    )
    .orderBy(desc(schema.eventJournal.seq))
    .limit(1);
  if (!previousFinished) return;

  await db
    .delete(schema.eventJournal)
    .where(
      and(
        eq(schema.eventJournal.threadId, threadId),
        lt(schema.eventJournal.seq, previousFinished.seq),
        inArray(schema.eventJournal.eventType, [...JOURNAL_ONLY_EVENT_TYPES]),
      ),
    );
}

async function appendJournalEvents(
  db: DrizzleDb,
  threadId: ThreadId,
  events: readonly JournalEventEnvelope[],
) {
  if (events.length === 0) throw new Error("Cannot append an empty journal batch");
  const values = sql.join(
    events.map((event, index) => {
      const turnId = deriveJournalTurnId(event);
      return sql`(${index + 1}::int, ${turnId}::uuid, ${event.type}::text, ${JSON.stringify(event)}::jsonb)`;
    }),
    sql`, `,
  );
  const [updated] = await db.execute<{ next_seq: string }>(sql`
    WITH bumped AS (
      UPDATE threads
      SET next_seq = next_seq + ${events.length}::int
      WHERE id = ${threadId}::uuid
      RETURNING next_seq
    ), inserted AS (
      INSERT INTO event_journal (thread_id, turn_id, seq, event_type, payload)
      SELECT ${threadId}::uuid, v.turn_id, bumped.next_seq - ${events.length}::int + v.ord, v.event_type, v.payload
      FROM bumped, (VALUES ${values}) AS v(ord, turn_id, event_type, payload)
    )
    SELECT bumped.next_seq::text AS next_seq,
           pg_notify('thread_events', ${threadId}::text || ':' || bumped.next_seq::text)
    FROM bumped
  `);

  if (!updated) {
    throw new Error(`Thread not found: ${threadId}`);
  }

  const lastSeq = BigInt(updated.next_seq);
  const firstSeq = lastSeq - BigInt(events.length) + 1n;

  const firstFinishedIndex = events.findIndex((event) =>
    REPLY_FINISHED_EVENT_TYPES.includes(event.type as (typeof REPLY_FINISHED_EVENT_TYPES)[number]),
  );
  if (firstFinishedIndex !== -1) {
    await pruneFinishedReplyTransportRows(db, threadId, firstSeq + BigInt(firstFinishedIndex));
  }

  return lastSeq;
}

export function createDrizzleEventJournalWriter(db: DrizzleDatabase): EventJournalWriter {
  return {
    async appendEvents(threadId: ThreadId, events: readonly JournalEventEnvelope[]) {
      const activeDb = currentDrizzleDb(db);
      if (activeDb !== db) {
        return appendJournalEvents(activeDb, threadId, events);
      }
      return db.transaction(async (tx) => appendJournalEvents(tx, threadId, events));
    },
    async appendEvent(threadId: ThreadId, event: JournalEventEnvelope) {
      return this.appendEvents(threadId, [event]);
    },
  };
}
