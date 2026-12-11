import type { ThreadId } from "@meridian/contracts/runtime";
import { type ChatState, NEUTRAL_CHAT_STATE, type ThreadKind } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { chatDraftId } from "../../../../shared/draft-owner.js";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import { deriveChatState } from "../../domain/chat-state.js";
import type { ChatStateReader } from "../../ports/repositories.js";
import { MAX_ACTIVE_LINEAGE_DEPTH } from "./active-lineage-sql.js";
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
          WITH RECURSIVE active_lineage AS (
            SELECT tr.id, tr.thread_id, tr.parent_turn_id, tr.position, tr.role, 0 AS depth
            FROM threads th
            JOIN turns tr ON tr.id = th.active_leaf_turn_id
            WHERE th.id IN (${sql.join(
              ids.map((id) => sql`${id}::uuid`),
              sql`, `,
            )})
            UNION ALL
            SELECT parent.id, parent.thread_id, parent.parent_turn_id, parent.position, parent.role,
              active_lineage.depth + 1
            FROM active_lineage
            JOIN turns parent ON parent.id = active_lineage.parent_turn_id
            WHERE active_lineage.depth < ${MAX_ACTIVE_LINEAGE_DEPTH}
          )
          SELECT DISTINCT ON (al.thread_id)
            al.thread_id,
            mr.model,
            mr.provider,
            mr.request_started_at AS started_at
          FROM active_lineage al
          JOIN model_responses mr ON mr.turn_id = al.id
          WHERE al.role = 'assistant'
            AND (mr.input_tokens > 0 OR mr.output_tokens > 0)
          ORDER BY al.thread_id, al.position DESC, mr.sequence DESC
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
  };
}
