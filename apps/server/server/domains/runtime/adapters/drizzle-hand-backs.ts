import { type UserMessageBlock, userMessageBlocksFromTurn } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../shared/drizzle-transaction.js";
import type { HandBackStore, StoredHandBack } from "../loop/delivery/delivery-ports.js";
import type { StopFacts, WriterRow } from "../loop/execution/stop-rule.js";

export function createDrizzleHandBacks(db: DrizzleDatabase): HandBackStore {
  const db_ = () => currentDrizzleDb(db);
  const inbox = schema.threadInboxMessages;

  return {
    async find(threadId, requestId) {
      const [row] = await db_()
        .select()
        .from(schema.threadHandBacks)
        .where(eq(schema.threadHandBacks.requestId, requestId))
        .limit(1);
      if (!row) return null;
      if (row.threadId !== threadId) return null;
      return {
        fingerprint: row.fingerprint,
        handedBack: row.handedBack,
        answered: row.answered,
        gone: row.gone,
        cancelledExecutionId: row.cancelledExecutionId,
      } satisfies StoredHandBack;
    },

    async readFacts(threadId, scope): Promise<StopFacts> {
      const [lease] = await db_()
        .select({
          executionId: schema.threadRunLeases.executionId,
          receipt: schema.threadRunLeases.adoptedMessageIds,
          turnId: schema.threadRunLeases.turnId,
        })
        .from(schema.threadRunLeases)
        .where(eq(schema.threadRunLeases.threadId, threadId))
        .for("update");
      const executionTurnsRows = lease
        ? await db_()
            .select({ id: schema.turns.id, metadata: schema.turns.metadata })
            .from(schema.turns)
            .where(
              and(
                eq(schema.turns.threadId, threadId),
                sql`${schema.turns.executionId}::text = ${lease.executionId}`,
              ),
            )
        : [];
      const executionTurnIds = executionTurnsRows.map((turn) => turn.id as string);
      const continuesTargetChange = executionTurnsRows.some(
        (turn) =>
          typeof turn.metadata === "object" &&
          turn.metadata !== null &&
          !Array.isArray(turn.metadata) &&
          typeof (turn.metadata as Record<string, unknown>).targetChangeHops === "number",
      );
      const carried = lease !== undefined && executionTurnIds.length > 0;
      const [holderRow] = lease?.turnId
        ? await db_()
            .select({ role: schema.turns.role })
            .from(schema.turns)
            .where(eq(schema.turns.id, lease.turnId))
            .limit(1)
        : [];
      const holder =
        holderRow?.role === "assistant" || holderRow?.role === "compaction" ? holderRow.role : null;

      const writer = and(
        eq(inbox.threadId, threadId),
        eq(inbox.intent, "message"),
        sql`${inbox.provenance}->>'kind' = 'writer'`,
      );
      const byExecution =
        executionTurnIds.length > 0
          ? inArray(inbox.deliveredByTurnId, executionTurnIds as TurnId[])
          : sql`FALSE`;
      let where: ReturnType<typeof and>;
      if (scope.kind === "ids") {
        where = and(writer, scope.ids.length > 0 ? inArray(inbox.id, [...scope.ids]) : sql`FALSE`);
      } else if (scope.kind === "all_pending") {
        where = and(writer, sql`${inbox.deliveredAt} IS NULL`);
      } else {
        const mine = scope.mine.length > 0 ? inArray(inbox.id, [...scope.mine]) : sql`FALSE`;
        where = and(
          writer,
          sql`(${inbox.deliveredAt} IS NULL OR ${byExecution} OR ${mine}
            OR (${inbox.handedBackBy} IS NOT NULL AND ${inbox.seq} <= ${scope.seenThrough}))`,
        );
      }
      const [writerAnswer] = carried
        ? await db_()
            .select({ id: schema.asks.id })
            .from(schema.asks)
            .where(
              and(
                eq(schema.asks.threadId, threadId),
                inArray(schema.asks.continuationTurnId, executionTurnIds as TurnId[]),
                sql`${schema.asks.resolution}->>'kind' = 'answers'`,
              ),
            )
            .limit(1)
        : [];
      const executionTurns = new Set(executionTurnIds);
      const hasSiblingsSql = sql<boolean>`EXISTS (
        SELECT 1
          FROM ${schema.turns} AS self_turn
          JOIN ${schema.turns} AS sib
            ON sib.thread_id = self_turn.thread_id
           AND sib.id <> self_turn.id
           AND sib.parent_turn_id IS NOT DISTINCT FROM self_turn.parent_turn_id
         WHERE self_turn.id = ${inbox}.${sql.identifier("id")}
           AND NOT EXISTS (
             SELECT 1
               FROM ${schema.threadInboxMessages} AS hb
              WHERE hb.id = sib.id
                AND hb.handed_back_by IS NOT NULL
           )
      )`;
      const rows = await db_()
        .select({
          id: inbox.id,
          seq: inbox.seq,
          deliveredAt: inbox.deliveredAt,
          deliveredByTurnId: inbox.deliveredByTurnId,
          handedBackBy: inbox.handedBackBy,
          hasSiblings: hasSiblingsSql,
        })
        .from(inbox)
        .where(where)
        .orderBy(asc(inbox.seq));
      return {
        execution: carried ? { id: lease.executionId, holder } : null,
        liveLease: lease ? { executionId: lease.executionId, holder } : null,
        receipt: lease?.receipt ?? [],
        continuesWriterAnswer: writerAnswer !== undefined || continuesTargetChange,
        rows: rows.map(
          (row): WriterRow => ({
            id: row.id,
            seq: row.seq,
            delivered: row.deliveredAt !== null,
            byExecution:
              row.deliveredByTurnId !== null && executionTurns.has(row.deliveredByTurnId as string),
            handedBackBy: row.handedBackBy,
            hasSiblings: row.hasSiblings === true,
          }),
        ),
      };
    },

    async record(threadId, requestId, fingerprint, decision) {
      await db_()
        .insert(schema.threadHandBacks)
        .values({
          requestId,
          threadId,
          fingerprint,
          handedBack: decision.handBack,
          answered: decision.answered,
          gone: decision.gone,
          cancelledExecutionId: decision.cancelledExecutionId ?? null,
        });
    },

    async cancelExecution(threadId: ThreadId, executionId) {
      const rows = await db_()
        .update(schema.threadRunLeases)
        .set({ cancelRequested: true })
        .where(
          and(
            eq(schema.threadRunLeases.threadId, threadId),
            eq(schema.threadRunLeases.executionId, executionId),
          ),
        )
        .returning({ threadId: schema.threadRunLeases.threadId });
      return rows.length > 0;
    },

    async contentOf(userTurnIds) {
      if (userTurnIds.length === 0) return [];
      const blocks = await db_()
        .select(schema.turnBlockReadColumns)
        .from(schema.turnBlocks)
        .where(inArray(schema.turnBlocks.turnId, [...userTurnIds] as TurnId[]))
        .orderBy(asc(schema.turnBlocks.sequence));
      return userTurnIds.map((userTurnId) => ({
        userTurnId,
        blocks: userMessageBlocksFromTurn(
          blocks.filter((block) => block.turnId === userTurnId),
        ) satisfies UserMessageBlock[],
      }));
    },
  };
}
