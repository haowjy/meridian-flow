import * as schema from "@meridian/database/schema";
import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type {
  CreateModelResponseInput,
  CreateModelResponseResult,
  LatestModelResponse,
  ModelResponseRepository,
} from "../../ports/repositories.js";
import { activeLineageCteBodySql } from "./active-lineage-sql.js";
import { mapModelResponse } from "./mappers.js";

export async function writeModelResponse(
  db: DrizzleDb,
  input: CreateModelResponseInput,
): Promise<CreateModelResponseResult> {
  const [row] = await currentDrizzleDb(db)
    .insert(schema.modelResponses)
    .values({
      ...(input.id ? { id: input.id } : {}),
      turnId: input.turnId,
      sequence: input.sequence,
      provider: input.provider,
      model: input.model,
      priceSource: input.priceSource,
      pricingSnapshot: input.pricingSnapshot ?? null,
      inputTokens: input.inputTokens ?? 0,
      outputTokens: input.outputTokens ?? 0,
      reasoningTokens: input.reasoningTokens ?? null,
      cacheReadTokens: input.cacheReadTokens ?? null,
      cacheWriteTokens: input.cacheWriteTokens ?? null,
      cacheReset: input.cacheReset ?? false,
      usageBreakdown: input.rawUsage ?? null,
      costUsd: input.costUsd ?? "0",
      millicredits: input.millicredits != null ? Number(input.millicredits) : null,
      stopReason: input.finishReason ?? null,
      requestParams: input.requestParams ?? null,
      responseMetadata: null,
      latencyMs: input.latencyMs ?? null,
      requestMessageCount: input.requestMessageCount,
      requestStartedAt: input.requestStartedAt ? new Date(input.requestStartedAt) : null,
      predictedCacheState: input.predictedCacheState,
      predictedCacheReason: input.predictedCacheReason,
      timeToFirstTokenMs: input.timeToFirstTokenMs ?? null,
      generationMs: input.generationMs ?? null,
    })
    .onConflictDoNothing({ target: schema.modelResponses.id })
    .returning();
  if (!row) {
    if (!input.id) throw new Error("Failed to create model response");
    const [existing] = await currentDrizzleDb(db)
      .select()
      .from(schema.modelResponses)
      .where(eq(schema.modelResponses.id, input.id));
    if (!existing) throw new Error("Failed to create model response");
    return { row: mapModelResponse(existing), inserted: false };
  }
  return { row: mapModelResponse(row), inserted: true };
}

const hasMeteredUsage = or(
  gt(schema.modelResponses.inputTokens, 0),
  gt(schema.modelResponses.outputTokens, 0),
);

const latestResponseFields = {
  turnId: schema.modelResponses.turnId,
  sequence: schema.modelResponses.sequence,
  model: schema.modelResponses.model,
  provider: schema.modelResponses.provider,
  requestStartedAt: schema.modelResponses.requestStartedAt,
  requestParams: schema.modelResponses.requestParams,
  inputTokens: schema.modelResponses.inputTokens,
  requestMessageCount: schema.modelResponses.requestMessageCount,
};

function mapLatestResponse(
  row: Pick<typeof schema.modelResponses.$inferSelect, keyof typeof latestResponseFields>,
): LatestModelResponse {
  const { requestParams, ...response } = row;
  return {
    ...response,
    ...(requestParams === null ? {} : { requestParams }),
    inputTokens: response.inputTokens ?? 0,
    requestStartedAt: response.requestStartedAt?.toISOString() ?? null,
  };
}

export function createDrizzleModelResponseRepository(db: DrizzleDb): ModelResponseRepository {
  return {
    async create(input: CreateModelResponseInput) {
      return writeModelResponse(db, input);
    },
    async findById(id) {
      const [row] = await currentDrizzleDb(db)
        .select()
        .from(schema.modelResponses)
        .where(eq(schema.modelResponses.id, id));
      return row ? mapModelResponse(row) : null;
    },
    async findLatestByThread(threadId) {
      const [row] = (await currentDrizzleDb(db).execute(sql`
        WITH RECURSIVE ${activeLineageCteBodySql(sql`tr.id = (SELECT active_leaf_turn_id FROM threads WHERE id = ${threadId}::uuid)`)}
        SELECT mr.turn_id, mr.sequence, mr.model, mr.provider, mr.request_started_at,
          mr.request_params, mr.input_tokens, mr.request_message_count
        FROM active_lineage al
        JOIN model_responses mr ON mr.turn_id = al.id
        WHERE al.role = 'assistant'
          AND (mr.input_tokens > 0 OR mr.output_tokens > 0)
        ORDER BY al.position DESC, mr.sequence DESC
        LIMIT 1
      `)) as unknown as Array<{
        turn_id: string;
        sequence: number;
        model: string;
        provider: string;
        request_started_at: Date | string | null;
        request_params: unknown;
        input_tokens: number | null;
        request_message_count: number | null;
      }>;
      if (!row) return null;
      return mapLatestResponse({
        turnId: row.turn_id as never,
        sequence: row.sequence,
        model: row.model,
        provider: row.provider,
        requestStartedAt:
          row.request_started_at === null
            ? null
            : row.request_started_at instanceof Date
              ? row.request_started_at
              : new Date(row.request_started_at),
        requestParams: row.request_params as never,
        inputTokens: row.input_tokens ?? 0,
        requestMessageCount: row.request_message_count ?? 0,
      });
    },
    async findLatestForTurns(turnIds) {
      if (turnIds.length === 0) return null;
      const [row] = await currentDrizzleDb(db)
        .select(latestResponseFields)
        .from(schema.modelResponses)
        .innerJoin(schema.turns, eq(schema.turns.id, schema.modelResponses.turnId))
        .where(
          and(
            inArray(schema.turns.id, turnIds),
            eq(schema.turns.role, "assistant"),
            hasMeteredUsage,
          ),
        )
        .orderBy(desc(schema.turns.position), desc(schema.modelResponses.sequence))
        .limit(1);
      return row ? mapLatestResponse(row) : null;
    },
    async listByTurnIds(turnIds) {
      if (turnIds.length === 0) return [];
      const rows = await currentDrizzleDb(db)
        .select()
        .from(schema.modelResponses)
        .where(inArray(schema.modelResponses.turnId, [...turnIds]))
        .orderBy(asc(schema.modelResponses.sequence));
      return rows.map(mapModelResponse);
    },
    async listByThread(threadId) {
      const rows = await currentDrizzleDb(db)
        .select({ response: schema.modelResponses })
        .from(schema.modelResponses)
        .innerJoin(schema.turns, eq(schema.turns.id, schema.modelResponses.turnId))
        .where(eq(schema.turns.threadId, threadId))
        .orderBy(asc(schema.modelResponses.sequence));
      return rows.map(({ response }) => mapModelResponse(response));
    },
    async sumUsageByThread(threadId) {
      const [row] = await currentDrizzleDb(db)
        .select({
          inputTokens: sql<number>`coalesce(sum(${schema.modelResponses.inputTokens}), 0)::int`,
          cacheReportedInputTokens: sql<number>`coalesce(sum(${schema.modelResponses.inputTokens}) filter (where ${schema.modelResponses.cacheReadTokens} is not null), 0)::int`,
          cacheReportedCalls: sql<number>`count(*) filter (where ${schema.modelResponses.cacheReadTokens} is not null)::int`,
          cacheReadTokens: sql<number>`coalesce(sum(${schema.modelResponses.cacheReadTokens}), 0)::int`,
          cacheWriteTokens: sql<number>`coalesce(sum(${schema.modelResponses.cacheWriteTokens}), 0)::int`,
          outputTokens: sql<number>`coalesce(sum(${schema.modelResponses.outputTokens}), 0)::int`,
          cacheResets: sql<number>`count(*) filter (where ${schema.modelResponses.cacheReset})::int`,
        })
        .from(schema.modelResponses)
        .innerJoin(schema.turns, eq(schema.turns.id, schema.modelResponses.turnId))
        .where(eq(schema.turns.threadId, threadId));
      return (
        row ?? {
          inputTokens: 0,
          cacheReadTokens: 0,
          cacheReportedInputTokens: 0,
          cacheReportedCalls: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          cacheResets: 0,
        }
      );
    },
    async cacheResetContext(threadId) {
      const activeDb = currentDrizzleDb(db);
      const [row] = (await activeDb.execute(sql`
        WITH RECURSIVE ${activeLineageCteBodySql(sql`tr.id = (SELECT active_leaf_turn_id FROM threads WHERE id = ${threadId}::uuid)`)}
        SELECT
          (
            SELECT mr.input_tokens
            FROM active_lineage al
            JOIN model_responses mr ON mr.turn_id = al.id
            WHERE mr.input_tokens > 0 OR mr.output_tokens > 0
            ORDER BY al.position DESC, mr.sequence DESC
            LIMIT 1
          ) AS previous_input_tokens,
          EXISTS (
            SELECT 1
            FROM active_lineage al
            JOIN model_responses mr ON mr.turn_id = al.id
            WHERE mr.cache_read_tokens > 0 OR mr.cache_write_tokens > 0
          ) AS has_cache_activity
      `)) as unknown as Array<{
        previous_input_tokens: number | null;
        has_cache_activity: boolean;
      }>;
      return {
        hasCacheActivity: row?.has_cache_activity ?? false,
        previousInputTokens: row?.previous_input_tokens ?? null,
      };
    },
    async listByTurn(turnId) {
      const rows = await currentDrizzleDb(db)
        .select()
        .from(schema.modelResponses)
        .where(eq(schema.modelResponses.turnId, turnId))
        .orderBy(asc(schema.modelResponses.sequence));
      return rows.map(mapModelResponse);
    },
  };
}
