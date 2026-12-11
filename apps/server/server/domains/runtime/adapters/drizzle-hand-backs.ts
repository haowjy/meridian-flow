import {
  isProviderDeclined,
  type UserMessageBlock,
  userMessageBlocksFromTurn,
} from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import * as schema from "@meridian/database/schema";
import { replyDrawsNothing } from "@meridian/thread-client/view";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../shared/drizzle-transaction.js";
import type { ThreadRepository } from "../../threads/index.js";
import type { HandBackStore, StoredHandBack } from "../loop/delivery/delivery-ports.js";
import { type ForgettingDeps, loadForgettingFacts } from "../loop/forget-failed-attempt.js";
import type { RetractableFailedAttempt, StopFacts, WriterRow } from "../loop/stop-rule.js";

export type HandBackReadRepos = ForgettingDeps & {
  threads: Pick<ThreadRepository, "findById">;
};

export function createDrizzleHandBacks(
  db: DrizzleDatabase,
  repos: HandBackReadRepos,
): HandBackStore {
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
      const executionTurnIds = lease
        ? (
            await db_()
              .select({ id: schema.turns.id })
              .from(schema.turns)
              .where(
                and(
                  eq(schema.turns.threadId, threadId),
                  sql`${schema.turns.executionId}::text = ${lease.executionId}`,
                ),
              )
          ).map((turn) => turn.id as string)
        : [];
      const carried = lease !== undefined && executionTurnIds.length > 0;
      const [holderRow] =
        carried && lease.turnId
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
      if (scope.kind === "failed") {
        let failedAttempt: RetractableFailedAttempt | null = null;
        const [pendingWriter] = carried
          ? []
          : await db_()
              .select({ id: inbox.id })
              .from(inbox)
              .where(and(writer, isNull(inbox.deliveredAt)))
              .limit(1);
        if (!carried && !pendingWriter) {
          const thread = await repos.threads.findById(threadId);
          const forgetting = await loadForgettingFacts(
            repos,
            threadId,
            thread?.activeLeafTurnId ?? null,
          );
          const latest = forgetting.latest;
          const pending = forgetting.members.filter(({ turn }) => turn.forgottenBy == null);
          if (
            latest?.id === scope.turnId &&
            latest.role === "assistant" &&
            latest.status === "error" &&
            latest.forgottenBy == null &&
            isProviderDeclined(latest.metadata) &&
            pending.every(
              ({ turn, delivered }) =>
                !turn.blocks.some((block) => block.blockType === "tool_use") &&
                replyDrawsNothing(turn, delivered),
            )
          ) {
            const writers = await db_()
              .select({ id: inbox.id })
              .from(inbox)
              .where(
                and(
                  writer,
                  inArray(
                    inbox.deliveredByTurnId,
                    forgetting.members.map(({ turn }) => turn.id),
                  ),
                  isNull(inbox.handedBackBy),
                ),
              )
              .orderBy(asc(inbox.seq));
            if (writers.length > 0) {
              failedAttempt = {
                writerIds: writers.map(({ id }) => id),
                latestTurnId: latest.id,
                forgetTurnIds: pending.map(({ turn }) => turn.id),
              };
            }
          }
        }
        return {
          execution: carried ? { id: lease.executionId, holder } : null,
          receipt: lease?.receipt ?? [],
          continuesWriterAnswer: false,
          rows: [],
          failedAttempt,
        };
      }
      const byExecution =
        executionTurnIds.length > 0
          ? inArray(inbox.deliveredByTurnId, executionTurnIds as TurnId[])
          : sql`FALSE`;
      let where: ReturnType<typeof and>;
      if (scope.kind === "ids") {
        where = and(writer, scope.ids.length > 0 ? inArray(inbox.id, [...scope.ids]) : sql`FALSE`);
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
      const rows = await db_()
        .select({
          id: inbox.id,
          seq: inbox.seq,
          deliveredAt: inbox.deliveredAt,
          deliveredByTurnId: inbox.deliveredByTurnId,
          handedBackBy: inbox.handedBackBy,
        })
        .from(inbox)
        .where(where)
        .orderBy(asc(inbox.seq));

      return {
        execution: carried ? { id: lease.executionId, holder } : null,
        receipt: lease?.receipt ?? [],
        continuesWriterAnswer: writerAnswer !== undefined,
        rows: rows.map(
          (row): WriterRow => ({
            id: row.id,
            seq: row.seq,
            delivered: row.deliveredAt !== null,
            byExecution:
              row.deliveredByTurnId !== null && executionTurns.has(row.deliveredByTurnId as string),
            handedBackBy: row.handedBackBy,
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
        .select()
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
