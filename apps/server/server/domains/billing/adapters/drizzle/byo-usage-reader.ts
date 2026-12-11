import type { BillingByoUsageEntry } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { modelResponses, projects, threads, turns } from "@meridian/database/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type { ByoUsageReader } from "../../domain/byo-usage-reader.js";

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

export function createDrizzleByoUsageReader(db: Database): ByoUsageReader {
  return {
    async listByoUsage(input): Promise<BillingByoUsageEntry[]> {
      const limit = Math.max(1, Math.min(input.limit ?? 20, 100));
      const rows = await currentDrizzleDb(db)
        .select({
          id: modelResponses.id,
          provider: modelResponses.provider,
          model: modelResponses.model,
          inputTokens: modelResponses.inputTokens,
          outputTokens: modelResponses.outputTokens,
          costUsd: modelResponses.costUsd,
          createdAt: modelResponses.createdAt,
        })
        .from(modelResponses)
        .innerJoin(turns, eq(modelResponses.turnId, turns.id))
        .innerJoin(threads, eq(turns.threadId, threads.id))
        .innerJoin(projects, eq(threads.projectId, projects.id))
        .where(
          and(
            eq(projects.userId, input.userId),
            sql`${modelResponses.pricingSnapshot}->>'billing' = 'byo'`,
          ),
        )
        .orderBy(desc(modelResponses.createdAt))
        .limit(limit);

      return rows.map((row) => ({
        id: row.id,
        provider: row.provider,
        model: row.model,
        authMode: "api_key",
        inputTokens: row.inputTokens ?? 0,
        outputTokens: row.outputTokens ?? 0,
        estimatedListPriceUsd: row.costUsd ?? "0.000000",
        createdAt: iso(row.createdAt),
      }));
    },
  };
}
