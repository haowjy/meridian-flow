import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Turn } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { pendingPlaceholderPredicate } from "@meridian/database/schema/pending-placeholder";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  type DrizzleDb,
  runDetachedAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import { lockThreadForMutation } from "../../../../shared/thread-work-lock.js";
import type { WorkProjectionMutation } from "../../../projects/index.js";
import { toDate } from "../../domain/contract-serialization.js";
import { turnCountsAsActivity } from "../../domain/turn-activity-policy.js";
import type {
  CreateTurnInput,
  TurnRepository,
  UpdateTurnStatusInput,
} from "../../ports/repositories.js";
import { TURN_GRAPH, type TurnGraph } from "../../ports/turn-graph.js";
import {
  activeLineageCteBodySql,
  isForgottenOnLineageSql,
  liveLineageCteBodySql,
} from "./active-lineage-sql.js";
import { notHandedBackSql } from "./handed-back.js";
import { mapTurn } from "./mappers.js";
import { createDrizzleTranscriptReader } from "./transcript-reader.js";

export function latestLocalRequesterTextSql(threadIds: readonly ThreadId[]) {
  return sql`
    SELECT listed.id AS thread_id,
           request.id AS turn_id,
           block.sequence,
           block.model_text
      FROM ${schema.threads} AS listed
      JOIN LATERAL (
        WITH RECURSIVE ${activeLineageCteBodySql(sql`tr.id = listed.active_leaf_turn_id`)},
        ${liveLineageCteBodySql()}
        SELECT candidate.id
          FROM live_lineage AS candidate
         WHERE candidate.thread_id = listed.id
           AND candidate.role = 'user'
           AND NOT ${isForgottenOnLineageSql("candidate", "live_lineage")}
           AND CASE
                 WHEN listed.kind = 'subagent'
                   THEN candidate.origin = 'system'
                    AND candidate.metadata->>'kind' = 'inbox_message'
                 ELSE candidate.origin = 'writer'
               END
         ORDER BY candidate.depth ASC
         LIMIT 1
      ) AS request ON TRUE
      JOIN ${schema.turnBlocks} AS block
        ON block.turn_id = request.id
       AND block.block_type = 'text'
       AND NULLIF(BTRIM(block.model_text), '') IS NOT NULL
     WHERE listed.id IN (${sql.join(
       threadIds.map((threadId) => sql`${threadId}::uuid`),
       sql`, `,
     )})
     ORDER BY listed.id, block.sequence
  `;
}

export async function lockThreadForTurnTransition(db: DrizzleDb, threadId: ThreadId) {
  const thread = await lockThreadForMutation(db, threadId);
  if (!thread) throw new Error(`Thread not found: ${threadId}`);
  return thread;
}

export async function writeTurnRollupRecompute(db: DrizzleDb, id: TurnId) {
  const activeDb = currentDrizzleDb(db);
  const [aggregate] = await activeDb
    .select({
      inputTokens: sql<number>`COALESCE(SUM(${schema.modelResponses.inputTokens}), 0)::int`,
      outputTokens: sql<number>`COALESCE(SUM(${schema.modelResponses.outputTokens}), 0)::int`,
      reasoningTokens: sql<number | null>`SUM(${schema.modelResponses.reasoningTokens})::int`,
      cacheReadTokens: sql<number | null>`SUM(${schema.modelResponses.cacheReadTokens})::int`,
      cacheWriteTokens: sql<number | null>`SUM(${schema.modelResponses.cacheWriteTokens})::int`,
      totalCostUsd: sql<string>`COALESCE(SUM(${schema.modelResponses.costUsd}), 0)::numeric(12,6)`,
      totalMillicredits: sql<number | null>`SUM(${schema.modelResponses.millicredits})`,
      responseCount: sql<number>`COUNT(*)::int`,
    })
    .from(schema.modelResponses)
    .where(eq(schema.modelResponses.turnId, id));
  const [latestResponse] = await activeDb
    .select({
      model: schema.modelResponses.model,
      provider: schema.modelResponses.provider,
      responseMetadata: schema.modelResponses.responseMetadata,
    })
    .from(schema.modelResponses)
    .where(eq(schema.modelResponses.turnId, id))
    .orderBy(desc(schema.modelResponses.sequence))
    .limit(1);

  const [row] = await activeDb
    .update(schema.turns)
    .set({
      totalInputTokens: aggregate?.inputTokens ?? 0,
      totalOutputTokens: aggregate?.outputTokens ?? 0,
      reasoningTokens: aggregate?.reasoningTokens ?? null,
      cacheReadTokens: aggregate?.cacheReadTokens ?? null,
      cacheWriteTokens: aggregate?.cacheWriteTokens ?? null,
      totalCostUsd: aggregate?.totalCostUsd ?? "0",
      totalMillicredits: aggregate?.totalMillicredits ?? null,
      responseCount: aggregate?.responseCount ?? 0,
      model: latestResponse?.model ?? null,
      provider: latestResponse?.provider ?? null,
      responseMetadata: latestResponse?.responseMetadata ?? null,
    })
    .where(eq(schema.turns.id, id))
    .returning();
  if (!row) throw new Error(`Turn not found: ${id}`);
  return mapTurn(row);
}

export function createDrizzleTurnRepository(
  db: DrizzleDatabase,
  workActivity: Pick<WorkProjectionMutation, "touchWorks">,
): TurnRepository {
  const active = () => currentDrizzleDb(db);
  const graph: TurnGraph = {
    async listByThread(threadId) {
      const rows = await active()
        .select()
        .from(schema.turns)
        .where(eq(schema.turns.threadId, threadId))
        .orderBy(asc(schema.turns.position));
      return rows.map(mapTurn);
    },
    async findById(id) {
      const [row] = await active().select().from(schema.turns).where(eq(schema.turns.id, id));
      return row ? mapTurn(row) : null;
    },
    async listAncestors(leafTurnId) {
      const rows = await active()
        .select()
        .from(schema.turns)
        .where(
          sql`${schema.turns.id} IN (
            WITH RECURSIVE ${activeLineageCteBodySql(sql`tr.id = ${leafTurnId}::uuid`)}
            SELECT id FROM active_lineage
          )`,
        )
        .orderBy(asc(schema.turns.position));
      return rows.map(mapTurn);
    },
  };
  return {
    ...createDrizzleTranscriptReader(db),
    [TURN_GRAPH]: graph,
    async create(input: CreateTurnInput) {
      return runInDrizzleTransaction(db, async () => {
        const { projectId } = await lockThreadForTurnTransition(db, input.threadId);
        const activeDb = currentDrizzleDb(db);

        if (input.id) {
          const [existingById] = await activeDb
            .select()
            .from(schema.turns)
            .where(eq(schema.turns.id, input.id));
          if (existingById) return mapTurn(existingById);
        }

        const [threadContext] = await activeDb
          .select({
            originType: schema.threads.originType,
            originTurnId: schema.threads.originTurnId,
          })
          .from(schema.threads)
          .where(eq(schema.threads.id, input.threadId));
        const [latest] = await activeDb
          .select({ position: sql<number | null>`MAX(${schema.turns.position})::int` })
          .from(schema.turns)
          .where(eq(schema.turns.threadId, input.threadId));
        let position = latest?.position == null ? 1 : latest.position + 1;
        if (latest?.position == null && threadContext?.originType === "fork") {
          if (!threadContext.originTurnId) {
            throw new Error(`Fork thread ${input.threadId} has no cutoff turn`);
          }
          const [cutoff] = await activeDb
            .select({ position: schema.turns.position })
            .from(schema.turns)
            .where(eq(schema.turns.id, threadContext.originTurnId as TurnId));
          if (!cutoff) throw new Error(`Fork cutoff turn not found: ${threadContext.originTurnId}`);
          position = cutoff.position + 1;
        }

        const [row] = await activeDb
          .insert(schema.turns)
          .values({
            id: input.id,
            threadId: input.threadId,
            parentTurnId: input.prevTurnId ?? null,
            position,
            promptBakeId: input.promptBakeId ?? null,
            compactionModel: input.compactionModel ?? null,
            role: input.role,
            origin: input.origin,
            runnerKind: input.runnerKind,
            aiWriteMode: input.writeMode ?? null,
            status: input.status ?? "pending",
            executionId: input.executionId ?? null,
            reservedForUserTurnIds: input.reservedForUserTurnIds
              ? [...input.reservedForUserTurnIds]
              : null,
            totalInputTokens: 0,
            totalOutputTokens: 0,
            totalCostUsd: "0",
            responseCount: 0,
            requestParams: input.requestParams ?? null,
            metadata: input.metadata ?? null,
            createdAt: input.createdAt === undefined ? undefined : toDate(input.createdAt),
          })
          .onConflictDoNothing({ target: schema.turns.id })
          .returning();
        if (!row) {
          if (!input.id) throw new Error("Failed to create turn");
          const existing = await graph.findById(input.id);
          if (!existing) throw new Error("Failed to create turn");
          return existing;
        }
        const now = new Date();
        const countsAsActivity = turnCountsAsActivity(input.origin);
        await activeDb
          .update(schema.threads)
          .set({
            activeLeafTurnId: row.id,
            ...(countsAsActivity ? { updatedAt: now } : {}),
          })
          .where(eq(schema.threads.id, row.threadId));
        if (countsAsActivity) {
          const [membership] = await activeDb
            .select({ workId: schema.threadWorks.workId })
            .from(schema.threadWorks)
            .where(
              and(
                eq(schema.threadWorks.threadId, row.threadId),
                eq(schema.threadWorks.isPrimary, true),
              ),
            );
          if (membership) {
            runDetachedAfterDrizzleCommit(() =>
              runInDrizzleTransaction(
                db,
                { label: "thread.stamp_activity", writeKeys: { projects: [projectId] } },
                async () => {
                  await workActivity.touchWorks([membership.workId], now);
                  await currentDrizzleDb(db)
                    .update(schema.projects)
                    .set({
                      updatedAt: sql`greatest(${schema.projects.updatedAt}, ${now.toISOString()}::timestamptz)`,
                      lastActivityAt: sql`greatest(${schema.projects.lastActivityAt}, ${now.toISOString()}::timestamptz)`,
                    })
                    .where(eq(schema.projects.id, projectId));
                },
              ),
            );
          }
        }
        return mapTurn(row);
      });
    },
    async listByExecution(threadId: ThreadId, executionId: string) {
      const rows = await currentDrizzleDb(db)
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            sql`${schema.turns.executionId} IS NOT NULL`,
            sql`${schema.turns.executionId}::text = ${executionId}`,
          ),
        )
        .orderBy(asc(schema.turns.position));
      return rows.map(mapTurn);
    },
    async findRetryReservation(threadId: ThreadId, replyTurnId: TurnId) {
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            sql`${schema.turns.metadata}->>'retryReplyId' = ${replyTurnId}`,
          ),
        )
        .orderBy(asc(schema.turns.position))
        .limit(1);
      return row ? mapTurn(row) : null;
    },
    async listHandedBackIds(threadId: ThreadId) {
      const rows = await currentDrizzleDb(db)
        .select({ id: schema.threadInboxMessages.id })
        .from(schema.threadInboxMessages)
        .where(
          and(
            eq(schema.threadInboxMessages.threadId, threadId),
            sql`${schema.threadInboxMessages.handedBackBy} IS NOT NULL`,
          ),
        );
      return new Set(rows.map((row) => row.id as string));
    },
    async listSiblingIdsByParents(threadId: ThreadId, prevTurnIds: readonly (TurnId | null)[]) {
      const result = new Map<TurnId | null, string[]>();
      let includeRoot = false;
      const nonNullParents = new Set<TurnId>();
      for (const parentId of prevTurnIds) {
        if (parentId === null) includeRoot = true;
        else nonNullParents.add(parentId);
      }
      const parentList = [...nonNullParents];
      if (!includeRoot && parentList.length === 0) return result;
      const parentCondition =
        includeRoot && parentList.length > 0
          ? or(isNull(schema.turns.parentTurnId), inArray(schema.turns.parentTurnId, parentList))
          : includeRoot
            ? isNull(schema.turns.parentTurnId)
            : inArray(schema.turns.parentTurnId, parentList);
      const rows = await currentDrizzleDb(db)
        .select({
          id: schema.turns.id,
          parentTurnId: schema.turns.parentTurnId,
        })
        .from(schema.turns)
        .where(
          and(eq(schema.turns.threadId, threadId), parentCondition, notHandedBackSql("turns.id")),
        )
        .orderBy(asc(schema.turns.position));
      for (const row of rows) {
        const key = (row.parentTurnId ?? null) as TurnId | null;
        const list = result.get(key);
        if (list) list.push(row.id);
        else result.set(key, [row.id]);
      }
      return result;
    },
    async hasSessionBeyond({ sessionId, throughTurnId }) {
      const [row] = (await currentDrizzleDb(db).execute(sql`
        SELECT EXISTS (
          SELECT 1
            FROM ${schema.turns} AS through
            JOIN ${schema.turns} AS later
              ON later.id <> through.id
             AND later.external_session_ref->>'sessionId' = ${sessionId}
             AND (
               later.created_at > through.created_at
               OR (later.created_at = through.created_at AND later.thread_id <> through.thread_id)
             )
           WHERE through.id = ${throughTurnId}
        ) AS beyond
      `)) as unknown as { beyond: boolean }[];
      return row?.beyond === true;
    },
    async forgetTurns(turnIds, byTurnId) {
      if (turnIds.length === 0) return [];
      const rows = await currentDrizzleDb(db)
        .update(schema.turns)
        .set({ forgottenByTurnId: byTurnId })
        .where(
          and(
            sql`${schema.turns.threadId} = (SELECT thread_id FROM turns WHERE id = ${byTurnId})`,
            inArray(schema.turns.id, [...turnIds]),
            sql`${schema.turns.forgottenByTurnId} IS NULL`,
          ),
        )
        .returning({ id: schema.turns.id });
      return rows.map((row) => row.id as TurnId);
    },
    async listMessageDeliveries(threadId: ThreadId) {
      const rows = await currentDrizzleDb(db)
        .select({
          id: schema.threadInboxMessages.id,
          byTurnId: schema.threadInboxMessages.deliveredByTurnId,
        })
        .from(schema.threadInboxMessages)
        .where(
          and(
            eq(schema.threadInboxMessages.threadId, threadId),
            eq(schema.threadInboxMessages.intent, "message"),
            sql`${schema.threadInboxMessages.deliveredAt} IS NOT NULL`,
            sql`${schema.threadInboxMessages.handedBackBy} IS NULL`,
          ),
        );
      return new Map(rows.map((row) => [row.id, { byTurnId: row.byTurnId ?? null }]));
    },
    async findById(id: TurnId) {
      const [row] = await active()
        .select()
        .from(schema.turns)
        .where(and(eq(schema.turns.id, id), notHandedBackSql("turns.id")));
      return row ? mapTurn(row) : null;
    },
    async findLatestHandoffSeed(threadId) {
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            eq(schema.turns.role, "system"),
            sql`${schema.turns.metadata}->>'kind' = 'derivation_seed'`,
            sql`${schema.turns.metadata}->>'derivation' = 'handoff'`,
          ),
        )
        .orderBy(desc(schema.turns.position))
        .limit(1);
      return row ? mapTurn(row) : null;
    },
    async findByControlId(threadId, controlId) {
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            sql`${schema.turns.metadata}->>'controlMessageId' = ${controlId}`,
          ),
        )
        .orderBy(desc(schema.turns.position))
        .limit(1);
      return row ? mapTurn(row) : null;
    },
    async listLatestLocalRequesterText(threadIds) {
      if (threadIds.length === 0) return new Map();
      const result = await currentDrizzleDb(db).execute(latestLocalRequesterTextSql(threadIds));
      const textByThread = new Map<ThreadId, string[]>();
      for (const row of result as unknown as Iterable<Record<string, unknown>>) {
        const threadId = row.thread_id as ThreadId;
        const text = String(row.model_text);
        const parts = textByThread.get(threadId) ?? [];
        parts.push(text);
        textByThread.set(threadId, parts);
      }
      return new Map([...textByThread].map(([threadId, parts]) => [threadId, parts.join("\n")]));
    },
    async listPendingPlaceholders(limit, afterTurnId) {
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Limit must be positive");
      const rows = await currentDrizzleDb(db)
        .select({ id: schema.turns.id, threadId: schema.turns.threadId, role: schema.turns.role })
        .from(schema.turns)
        .where(
          and(
            pendingPlaceholderPredicate({ status: schema.turns.status, role: schema.turns.role }),
            or(ne(schema.turns.role, "compaction"), isNotNull(schema.turns.executionId)),
            ...(afterTurnId ? [gt(schema.turns.id, afterTurnId)] : []),
          ),
        )
        .orderBy(asc(schema.turns.id))
        .limit(limit);
      return rows.map((row) => ({ ...row, role: row.role as Turn["role"] }));
    },
    async findRunningAssistantId(threadId, options) {
      const [row] = await currentDrizzleDb(db)
        .select({ id: schema.turns.id })
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            eq(schema.turns.role, "assistant"),
            inArray(schema.turns.status, ["pending", "streaming"]),
            ...(options?.createdAfter ? [gte(schema.turns.createdAt, options.createdAfter)] : []),
          ),
        )
        .orderBy(desc(schema.turns.position))
        .limit(1);
      return (row?.id as TurnId | undefined) ?? null;
    },
    async updateStatus(id, input: UpdateTurnStatusInput) {
      const patch: {
        status: Turn["status"];
        finishReason?: Turn["finishReason"];
        completedAt?: Date | null;
        error?: string | null;
        promptBakeId?: Turn["promptBakeId"];
        compactionModel?: string | null;
        metadata?: Turn["metadata"];
        externalSessionRef?: Turn["externalSessionRef"];
      } = { status: input.status };
      if (input.finishReason !== undefined) patch.finishReason = input.finishReason;
      if (input.completedAt !== undefined) {
        patch.completedAt = input.completedAt === null ? null : toDate(input.completedAt);
      }
      if (input.error !== undefined) patch.error = input.error;
      if (input.compactionModel !== undefined) patch.compactionModel = input.compactionModel;
      if (input.promptBakeId !== undefined) patch.promptBakeId = input.promptBakeId;
      if (input.metadata !== undefined) patch.metadata = input.metadata;
      if (input.externalSessionRef !== undefined)
        patch.externalSessionRef = input.externalSessionRef;
      const [row] = await currentDrizzleDb(db)
        .update(schema.turns)
        .set(patch)
        .where(eq(schema.turns.id, id))
        .returning();
      if (!row) throw new Error(`Turn not found: ${id}`);
      return mapTurn(row);
    },
    async resolveSubtreeLeaf(threadId, targetTurnId) {
      const result = await currentDrizzleDb(db).execute(sql`
        WITH RECURSIVE subtree AS (
          SELECT t.id, t.position
            FROM ${schema.turns} AS t
           WHERE t.id = ${targetTurnId}::uuid
             AND t.thread_id = ${threadId}::uuid
          UNION ALL
          SELECT c.id, c.position
            FROM ${schema.turns} AS c
            JOIN subtree AS s ON c.parent_turn_id = s.id
           WHERE c.thread_id = ${threadId}::uuid
        )
        SELECT s.id
          FROM subtree AS s
         WHERE NOT EXISTS (
           SELECT 1
             FROM ${schema.threadInboxMessages} AS hb
            WHERE hb.id = s.id
              AND hb.handed_back_by IS NOT NULL
         )
         ORDER BY s.position DESC
         LIMIT 1
      `);
      const [row] = Array.from(result as unknown as Iterable<{ id: string }>);
      return (row?.id as TurnId | undefined) ?? null;
    },
    async claimQueuedCompaction(turnId, input) {
      const [row] = await currentDrizzleDb(db)
        .update(schema.turns)
        .set({
          executionId: input.executionId,
          ...(input.runnerKind ? { runnerKind: input.runnerKind } : {}),
          ...(input.writeMode !== undefined ? { aiWriteMode: input.writeMode } : {}),
          ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
        })
        .where(
          and(
            eq(schema.turns.id, turnId),
            eq(schema.turns.role, "compaction"),
            eq(schema.turns.status, "pending"),
            isNull(schema.turns.executionId),
          ),
        )
        .returning();
      return row ? mapTurn(row) : null;
    },
    async listUnclaimedQueuedCompactions(threadId) {
      const rows = await currentDrizzleDb(db)
        .select()
        .from(schema.turns)
        .where(
          and(
            eq(schema.turns.threadId, threadId),
            eq(schema.turns.role, "compaction"),
            eq(schema.turns.status, "pending"),
            isNull(schema.turns.executionId),
          ),
        )
        .orderBy(asc(schema.turns.position));
      return rows.map(mapTurn);
    },
    async recomputeRollups(id) {
      return writeTurnRollupRecompute(db, id);
    },
  };
}
