import { modelTierSchema } from "@meridian/contracts/protocol";
import { resolveAlias } from "@meridian-flow/mars-schema";
import type { CompactionPolicy } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import type { PriceSchedule } from "../../domains/runtime/costing/pricing.js";
import catalogJson from "./model-catalog.json" with { type: "json" };

const rate = z.number().nonnegative();
const rates = {
  input: rate,
  output: rate,
  cache_read: rate.optional(),
  cache_write: rate.optional(),
  cache_write_long: rate.optional(),
};

const price = z.strictObject({
  ...rates,
  tiers: z
    .array(
      z.strictObject({
        ...rates,
        tier: z.strictObject({ type: z.literal("context"), size: z.number().int().positive() }),
      }),
    )
    .optional(),
}) satisfies z.ZodType<PriceSchedule>;

const compactionPolicy = z.strictObject({
  budgetTokens: z.number().int().positive(),
  outputReserveCeilingTokens: z.number().int().positive(),
  wrapUpRoomFraction: z.number().min(0).max(1),
}) satisfies z.ZodType<CompactionPolicy>;

const family = z.strictObject({
  maker: z.string(),
  match: z.array(z.string()).min(1),
  exclude: z.array(z.string()).optional(),
  tier: modelTierSchema,
  defaultRunner: z.enum(["claude"]).optional(),
});

const catalogModel = z.strictObject({
  family: z.string(),
  price,
  route: z.strictObject({ host: z.string(), model: z.string() }).optional(),
  compaction: compactionPolicy.partial().optional(),
});

const catalog = z.strictObject({
  defaultModel: z.string(),
  compactionSummarizerModel: z.string(),
  compaction: compactionPolicy,
  families: z.record(z.string(), family),
  models: z.record(z.string(), catalogModel),
});

export type ModelFamily = z.infer<typeof family> & { id: string };
export type CatalogModel = z.infer<typeof catalogModel>;

const parsed = catalog.parse(catalogJson);

export const DEFAULT_MODEL_ID = parsed.defaultModel;
export const COMPACTION_SUMMARIZER_MODEL_ID = parsed.compactionSummarizerModel;
export const DEFAULT_COMPACTION_POLICY: CompactionPolicy = parsed.compaction;
export const FAMILIES: readonly ModelFamily[] = Object.entries(parsed.families).map(
  ([id, entry]) => ({ id, ...entry }),
);
export const CATALOG_MODELS: Readonly<Record<string, CatalogModel>> = parsed.models;

export function compactionPolicyFor(modelId: string | undefined): CompactionPolicy {
  const override = modelId === undefined ? undefined : parsed.models[modelId]?.compaction;
  return override ? { ...parsed.compaction, ...override } : parsed.compaction;
}

/** The newest of `rows` the family's globs match, by Mars's alias rule. */
export function newestInFamily(
  family: ModelFamily,
  rows: { id: string; provider: string; release_date?: string }[],
): string | null {
  return resolveAlias(rows, { match: [...family.match], exclude: [...(family.exclude ?? [])] });
}

export function familyAdmits(family: ModelFamily, modelId: string): boolean {
  return newestInFamily(family, [{ id: modelId, provider: family.maker }]) !== null;
}
