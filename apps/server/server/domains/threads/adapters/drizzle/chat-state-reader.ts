import type { ThreadId } from "@meridian/contracts/runtime";
import { type ChatState, NEUTRAL_CHAT_STATE, type ThreadKind } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { chatDraftId } from "../../../../shared/draft-owner.js";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import { deriveChatState } from "../../domain/chat-state.js";
import type { ChatStateReader, ChatStateSnapshotInput } from "../../ports/repositories.js";
import { threadActionRequiredSql } from "./visible-conversation-sql.js";

export type ColdAtResolver = (
  model: string,
  provider: string,
  kind: ThreadKind,
  requestStartMs: number,
) => string | null;

const noColdAt: ColdAtResolver = () => null;

const pendingReviewCountSql = sql<number>`COALESCE((
  SELECT COALESCE(d.pending_document_count, 0) + COALESCE(d.pending_folder_count, 0)
  FROM drafts d
  WHERE d.id = (${chatDraftId}) AND d.deleted_at IS NULL
), 0)::int`;

export function createDrizzleChatStateReader(
  db: DrizzleDatabase,
  coldAtForModel: ColdAtResolver = noColdAt,
): ChatStateReader {
  const db_ = () => currentDrizzleDb(db);

  async function readMany(threadIds: readonly ThreadId[]): Promise<Map<ThreadId, ChatState>> {
    const result = new Map<ThreadId, ChatState>();
    if (threadIds.length === 0) return result;
    const ids = [...new Set(threadIds)];
    const conn = db_();

    const [threadRows, leaseRows, handoffRows, queuedRows, subagentRows, latestResponses] =
      await Promise.all([
        conn
          .select({
            id: schema.threads.id,
            kind: schema.threads.kind,
            blockedReason: schema.threads.inboxBlockedReason,
            hasOpenAsk: threadActionRequiredSql({
              activeLeafTurnId: schema.threads.activeLeafTurnId,
            }),
            toReview: pendingReviewCountSql,
          })
          .from(schema.threads)
          .where(inArray(schema.threads.id, ids)),

        // Read ANY lease row regardless of expiresAt so a dead run stays Working until recovery settles it.
        conn
          .select({ threadId: schema.threadRunLeases.threadId })
          .from(schema.threadRunLeases)
          .where(inArray(schema.threadRunLeases.threadId, ids)),

        conn
          .selectDistinct({ threadId: schema.turns.threadId })
          .from(schema.turns)
          .where(
            and(
              inArray(schema.turns.threadId, ids),
              eq(schema.turns.role, "system"),
              eq(schema.turns.status, "pending"),
              sql`${schema.turns.metadata}->>'kind' = 'derivation_seed'`,
              sql`${schema.turns.metadata}->>'derivation' = 'handoff'`,
            ),
          ),

        conn
          .selectDistinct({ threadId: schema.threadInboxMessages.threadId })
          .from(schema.threadInboxMessages)
          .where(
            and(
              inArray(schema.threadInboxMessages.threadId, ids),
              isNull(schema.threadInboxMessages.deliveredAt),
              sql`COALESCE(${schema.threadInboxMessages.body}->>'kind', '') <> 'work_context_refresh'`,
            ),
          ),

        conn
          .selectDistinct({ parentThreadId: schema.threads.parentThreadId })
          .from(schema.threads)
          .where(
            and(
              inArray(schema.threads.parentThreadId, ids),
              eq(schema.threads.kind, "subagent"),
              eq(schema.threads.spawnStatus, "running"),
              isNull(schema.threads.deletedAt),
            ),
          ),

        conn.execute<{
          thread_id: string;
          model: string;
          provider: string;
          started_at: Date | string | null;
        }>(sql`
          SELECT DISTINCT ON (tr.thread_id)
            tr.thread_id,
            mr.model,
            mr.provider,
            mr.request_started_at AS started_at
          FROM model_responses mr
          JOIN turns tr ON tr.id = mr.turn_id
          WHERE tr.thread_id IN (${sql.join(
            ids.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
            AND tr.role = 'assistant'
            AND (mr.input_tokens > 0 OR mr.output_tokens > 0)
          ORDER BY tr.thread_id, tr.position DESC, mr.sequence DESC
        `),
      ]);

    const leased = new Set<string>(leaseRows.map((row) => row.threadId));
    for (const row of handoffRows) leased.add(row.threadId);
    const queued = new Set<string>(queuedRows.map((row) => row.threadId));
    const runningSubagents = new Set<string>(
      subagentRows.map((row) => row.parentThreadId).filter((id): id is ThreadId => id !== null),
    );
    const responseByThread = new Map<
      string,
      { model: string; provider: string; startedAtMs: number }
    >();
    for (const row of latestResponses as unknown as Iterable<{
      thread_id: string;
      model: string;
      provider: string;
      started_at: Date | string | null;
    }>) {
      if (row.started_at === null) continue;
      const startedAtMs =
        row.started_at instanceof Date
          ? row.started_at.getTime()
          : new Date(row.started_at).getTime();
      if (Number.isFinite(startedAtMs)) {
        responseByThread.set(row.thread_id, {
          model: row.model,
          provider: row.provider,
          startedAtMs,
        });
      }
    }

    for (const row of threadRows) {
      const latest = responseByThread.get(row.id);
      const coldAt = latest
        ? coldAtForModel(latest.model, latest.provider, row.kind as ThreadKind, latest.startedAtMs)
        : null;
      result.set(
        row.id as ThreadId,
        deriveChatState({
          hasLease: leased.has(row.id),
          hasQueuedWork: queued.has(row.id),
          hasRunningSubagent: runningSubagents.has(row.id),
          hasOpenAsk: row.hasOpenAsk,
          blockedReason: row.blockedReason,
          coldAt,
          toReview: row.toReview,
        }),
      );
    }

    return result;
  }

  return {
    readMany,
    async read(threadId: ThreadId): Promise<ChatState> {
      const states = await readMany([threadId]);
      return states.get(threadId) ?? NEUTRAL_CHAT_STATE;
    },
    async readForSnapshot(input: ChatStateSnapshotInput): Promise<ChatState> {
      const [row] = await db_()
        .select({
          blockedReason: schema.threads.inboxBlockedReason,
          toReview: pendingReviewCountSql,
        })
        .from(schema.threads)
        .where(eq(schema.threads.id, input.threadId))
        .limit(1);
      if (!row) return NEUTRAL_CHAT_STATE;
      const coldAt = input.latestResponse
        ? coldAtForModel(
            input.latestResponse.model,
            input.latestResponse.provider,
            input.kind,
            input.latestResponse.startedAtMs,
          )
        : null;
      return deriveChatState({
        hasLease: input.hasLease,
        hasQueuedWork: input.hasQueuedWork,
        hasRunningSubagent: input.hasRunningSubagent,
        hasOpenAsk: input.hasOpenAsk,
        blockedReason: row.blockedReason,
        coldAt,
        toReview: row.toReview,
      });
    },
  };
}
