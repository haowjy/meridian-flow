import type { BuiltinAdapter, TokenizerFamily } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import { PROMPT_HINT_NAMES } from "../../domains/runtime/loop/prompt/prompt-hint-catalog.js";
import modelDataJson from "./model-data.json" with { type: "json" };

const provenance = {
  source: z.string().url(),
  checked: z.iso.date(),
  note: z.string().optional(),
};

function fact<T extends z.ZodType>(value: T) {
  return z.strictObject({ value, ...provenance });
}

const price = z.strictObject({
  input: z.number().nonnegative(),
  output: z.number().nonnegative(),
  cache_read: z.number().nonnegative().optional(),
  cache_write: z.number().nonnegative().optional(),
});

const lifetime = z.number().int().positive().nullable();

const promptCache = z.strictObject({
  kind: z.enum(["explicit", "automatic"]),
  shortTtlSeconds: lifetime,
  longTtlSeconds: lifetime,
});

const mediaLimits = z.strictObject({
  maxImageBytes: z.number().int().positive().optional(),
  maxSide: z.number().int().positive().optional(),
  maxImages: z.number().int().positive().optional(),
  maxTotalImageBytes: z.number().int().positive().optional(),
  maxRequestBytes: z.number().int().positive().optional(),
  manyImages: z
    .strictObject({ above: z.number().int().positive(), maxSide: z.number().int().positive() })
    .optional(),
});

const modelFacts = z.strictObject({
  tokenizer: fact(
    z.enum(["anthropic", "o200k", "gemini", "deepseek"] satisfies TokenizerFamily[]),
  ).optional(),
  promptCache: fact(promptCache).optional(),
  longCacheWrite: fact(z.strictObject({ multiplier: z.number().positive() })).optional(),
  thinksByDefault: fact(z.literal(true)).optional(),
  maxLinkBytes: fact(z.number().int().positive()).optional(),
  mediaLimits: fact(mediaLimits).optional(),
  maxOutputTokens: fact(z.number().int().positive()).optional(),
  functionCallIds: fact(z.literal(true)).optional(),
  promptHints: z.partialRecord(z.enum(PROMPT_HINT_NAMES), z.strictObject(provenance)).optional(),
  projectToolSchema: fact(z.literal(true)).optional(),
  price: fact(price).optional(),
});

const providerData = z.strictObject({
  adapter: z.enum([
    "anthropic",
    "openai",
    "openai-compatible",
    "gemini",
  ] satisfies BuiltinAdapter[]),
  apiKeyEnv: z.string(),
  baseUrl: z.string().url().optional(),
  imageLinks: fact(z.literal(true)).optional(),
  continuousUsageStats: fact(z.literal(true)).optional(),
  modelsDev: z.string().optional(),
  models: z.record(z.string(), modelFacts),
});

const modelData = z.strictObject({ providers: z.record(z.string(), providerData) });

export type ModelFacts = z.infer<typeof modelFacts>;
export type ProviderData = z.infer<typeof providerData> & { id: string };
const parsed = modelData.parse(modelDataJson);

export const PROVIDERS: readonly ProviderData[] = Object.entries(parsed.providers).map(
  ([id, provider]) => ({ id, ...provider }),
);

export function factsOf(provider: ProviderData, modelId: string): ModelFacts {
  return { ...provider.models["*"], ...provider.models[modelId] };
}

/** The models.dev provider key a provider's rows sit under in the snapshot. */
export function snapshotKey(provider: ProviderData): string {
  return provider.modelsDev ?? provider.id;
}
