import { effortLevels } from "@meridian-flow/mars-schema";
import {
  assertModelsOnWire,
  type BuiltinAdapter,
  type InputModality,
  type MediaLimits,
  type PromptCacheDescriptor,
  type ProviderConfig,
  type ProviderModel,
  type ReasoningSupport,
  type TokenizerFamily,
} from "@meridian-flow/runtime/gateway";
import type { PriceSchedule, ProviderCost, Rates } from "../../domains/runtime/costing/pricing.js";
import {
  PROMPT_HINT_NAMES,
  type PromptHintName,
} from "../../domains/runtime/loop/prompt/prompt-hint-catalog.js";
import {
  CATALOG_MODELS,
  COMPACTION_SUMMARIZER_MODEL_ID,
  DEFAULT_MODEL_ID,
  FAMILIES,
  familyAdmits,
  type ModelFamily,
  newestInFamily,
} from "./model-catalog.js";
import { factsOf, PROVIDERS, type ProviderData, snapshotKey } from "./model-data.js";

export interface RegisteredModel {
  id: string;
  maker: string;
  family: string;
  tier: ModelFamily["tier"];
  newest: boolean;
  tokenizer: TokenizerFamily;
  displayName: string;
  releaseDate?: string;
  contextWindow: number;
  maxOutputTokens: number;
  inputModalities: readonly InputModality[];
  maxLinkBytes?: number;
  mediaLimits?: MediaLimits;
  projectToolSchema?: true;
  functionCallIds?: true;
  reasoning: ReasoningSupport;
}

export interface RegisteredOffering {
  model: RegisteredModel;
  /** Flow's list price: what a writer is charged before the margin. */
  writerPrice: PriceSchedule;
  /** What the serving host charges. `hostModel` differs from the model's id for a routed model. */
  providerCost: ProviderCost;
  promptCache: PromptCacheDescriptor;
}

export interface RegisteredProvider {
  id: string;
  adapter: BuiltinAdapter;
  apiKeyEnv: string;
  baseUrl?: string;
  imageLinks?: true;
  continuousUsageStats?: true;
  offerings: readonly RegisteredOffering[];
}

export interface ModelRegistry {
  providers: readonly RegisteredProvider[];
  defaultModel: string;
  compactionSummarizerModel: string;
  promptHintsByModel: ReadonlyMap<string, readonly PromptHintName[]>;
}

export interface SnapshotModel {
  name: string;
  release_date?: string;
  tool_call: boolean;
  /** Absent on a routed model's maker row: only its host's row is served. */
  limit?: { context: number; output: number };
  modalities?: { input: readonly InputModality[] };
  reasoning_options: readonly (
    | { type: "toggle" }
    | { type: "effort"; values: readonly string[] }
    | { type: "budget_tokens"; min?: number }
  )[];
  /** Absent on a routed model's maker row: only its host's row is priced. */
  cost?: {
    input: number;
    output: number;
    cache_read?: number;
    cache_write?: number;
    tiers?: readonly {
      input: number;
      output: number;
      cache_read?: number;
      cache_write?: number;
      tier: { type: string; size: number };
    }[];
  };
}

/** models.dev rows by its provider key, then model id. */
export interface ModelsSnapshot {
  takenAt: string;
  providers: Readonly<Record<string, Readonly<Record<string, SnapshotModel>>>>;
}

function toReasoning(model: SnapshotModel, thinksByDefault: boolean): ReasoningSupport {
  const effort = model.reasoning_options.find((option) => option.type === "effort");
  const values = effort?.type === "effort" ? effort.values : [];
  const toggle = model.reasoning_options.some((option) => option.type === "toggle");
  const offered = new Set<string>(toggle ? ["none", ...values] : values);
  return {
    efforts: effortLevels().filter((level) => offered.has(level)),
    ...(thinksByDefault ? { thinksByDefault: true as const } : {}),
  };
}

export function unservableReason(model: Partial<SnapshotModel>): string | undefined {
  const { cost, limit, modalities } = model;
  if (!cost || typeof cost.input !== "number" || typeof cost.output !== "number") {
    return "models.dev lists no input and output price for it";
  }
  if (!limit || !modalities) return "models.dev lists no limit or input modalities for it";
  if (!model.tool_call) return "it does not support tool calls";
  for (const step of cost.tiers ?? []) {
    if (step.tier.type !== "context")
      return `its cost tier is a ${step.tier.type} tier, not a context tier`;
    const unset = (["cache_read", "cache_write"] as const).find(
      (rate) => cost[rate] !== undefined && step[rate] === undefined,
    );
    if (unset) return `a cost tier sets no ${unset} while the base price does`;
  }
  return undefined;
}

function strayFactKeys(snapshot: ModelsSnapshot): string[] {
  return PROVIDERS.flatMap((row) =>
    Object.keys(row.models)
      .filter((id) => id !== "*" && !snapshot.providers[snapshotKey(row)]?.[id])
      .map(
        (id) =>
          `- \`${row.id}/${id}\` has facts in \`model-data.json\`, but the model is not in the snapshot. Delete them.`,
      ),
  );
}

export function modelDataGaps(snapshot: ModelsSnapshot): string[] {
  return strayFactKeys(snapshot);
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;

function ratesOf(source: Omit<Rates, "cache_write_long">, longWrite?: number): Rates {
  return {
    input: source.input,
    output: source.output,
    ...(source.cache_read === undefined ? {} : { cache_read: source.cache_read }),
    ...(source.cache_write === undefined ? {} : { cache_write: source.cache_write }),
    ...(longWrite === undefined ? {} : { cache_write_long: round6(source.input * longWrite) }),
  };
}

/** What `hostModel` charges: models.dev's row with the provider's own price and long cache-write facts applied. */
function providerCostOf(
  snapshot: ModelsSnapshot,
  provider: ProviderData,
  hostModel: string,
  cost: NonNullable<SnapshotModel["cost"]>,
): ProviderCost {
  const { price: override, longCacheWrite } = factsOf(provider, hostModel);
  if (override && cost.tiers) {
    throw new Error(`${provider.id}/${hostModel}: a price override cannot sit on context tiers`);
  }
  const unset = (["cache_read", "cache_write"] as const).find(
    (rate) => cost[rate] !== undefined && override && override.value[rate] === undefined,
  );
  if (unset) {
    throw new Error(
      `${provider.id}/${hostModel}: models.dev bills ${unset} and the price override sets none`,
    );
  }
  const multiplier = longCacheWrite?.value.multiplier;
  const base = override?.value ?? cost;
  return {
    host: provider.id,
    hostModel,
    schedule: {
      ...ratesOf(base, multiplier),
      ...(cost.tiers
        ? {
            tiers: cost.tiers.map((step) => ({
              ...ratesOf(step, multiplier),
              tier: { type: "context" as const, size: step.tier.size },
            })),
          }
        : {}),
    },
    source: [
      `models.dev snapshot ${snapshot.takenAt}`,
      ...(override ? [`price per ${override.source} (checked ${override.checked})`] : []),
      ...(longCacheWrite
        ? [
            `long-TTL cache write ${multiplier}x input per ${longCacheWrite.source} (checked ${longCacheWrite.checked})`,
          ]
        : []),
    ].join("; "),
  };
}

const CACHE_RATES = ["cache_read", "cache_write", "cache_write_long"] as const;

/** A writer price must set every rate class its host bills, so no class falls back to the input rate. */
function writerPriceGaps(id: string, writer: PriceSchedule, host: PriceSchedule): string[] {
  const billed = new Set(
    [host, ...(host.tiers ?? [])].flatMap((rates) =>
      CACHE_RATES.filter((rate) => rates[rate] !== undefined),
    ),
  );
  const gaps = [writer, ...(writer.tiers ?? [])].flatMap((rates) =>
    [...billed]
      .filter((rate) => rates[rate] === undefined)
      .map((rate) => `${id}: the host bills ${rate} and its writer price sets none`),
  );
  if (host.tiers?.length && !writer.tiers?.length) {
    gaps.push(`${id}: the host has a price tier and its writer price has none`);
  }
  return gaps;
}

function pickerNames(
  family: ModelFamily,
  newest: string | null,
  rows: Readonly<Record<string, SnapshotModel>>,
  ids: readonly string[],
): Map<string, string> {
  const version = (id: string) => /\d+(\.\d+)*/.exec(rows[id].name)?.[0] ?? id;
  const older = ids.filter((id) => id !== newest);
  const names = new Map<string, string>(newest === null ? [] : [[newest, family.id]]);
  for (const id of older) {
    const same = older.filter((other) => version(other) === version(id));
    const base = same.reduce((a, b) =>
      b.length < a.length || (b.length === a.length && b < a) ? b : a,
    );
    const mark =
      id === base ? "" : id.startsWith(base) ? id.slice(base.length).replace(/^[-_.]/, "") : id;
    names.set(id, [family.id, version(id), mark].filter(Boolean).join(" "));
  }
  return names;
}

export function buildModelRegistry(snapshot: ModelsSnapshot): ModelRegistry {
  const rowAt = (key: string, id: string) => snapshot.providers[key]?.[id];
  const admitted = Object.entries(CATALOG_MODELS).map(([id, entry]) => {
    const family = FAMILIES.find((candidate) => candidate.id === entry.family);
    if (!family) throw new Error(`${id}: model-catalog.json has no family \`${entry.family}\``);
    if (!familyAdmits(family, id)) {
      throw new Error(`${id}: the globs of its family \`${family.id}\` do not match it`);
    }
    const makerRow = rowAt(family.maker, id);
    if (!makerRow) {
      throw new Error(
        `${id}: the snapshot has no ${family.maker} row for it; run pnpm models:refresh`,
      );
    }
    return { id, entry, family, makerRow };
  });

  const names = new Map<string, string>();
  const newestIds = new Set<string>();
  for (const family of FAMILIES) {
    const members = admitted.filter((model) => model.family === family);
    const rows = Object.fromEntries(members.map((model) => [model.id, model.makerRow]));
    const newest = newestInFamily(
      family,
      members.map((model) => ({
        id: model.id,
        provider: family.maker,
        release_date: model.makerRow.release_date,
      })),
    );
    if (newest !== null) newestIds.add(newest);
    for (const [id, name] of pickerNames(
      family,
      newest,
      rows,
      members.map((model) => model.id),
    )) {
      names.set(id, name);
    }
  }

  const promptHintsByModel = new Map<string, readonly PromptHintName[]>();
  const offerings = admitted.map(({ id, entry, family, makerRow }) => {
    const makerProvider = PROVIDERS.find((row) => snapshotKey(row) === family.maker);
    const provider = entry.route
      ? PROVIDERS.find((row) => row.id === entry.route?.host)
      : makerProvider;
    if (!provider) {
      throw new Error(
        entry.route
          ? `${id}: its route names host ${entry.route.host}, which model-data.json lacks`
          : `${id}: its maker ${family.maker} has no provider in model-data.json; add one or give the model a route`,
      );
    }
    const hostModel = entry.route?.model ?? id;
    const row = rowAt(snapshotKey(provider), hostModel);
    if (!row) {
      throw new Error(
        `${id}: the snapshot has no ${snapshotKey(provider)} row for ${hostModel}; run pnpm models:refresh`,
      );
    }
    if (
      entry.route &&
      (row.release_date === undefined || row.release_date !== makerRow.release_date)
    ) {
      throw new Error(
        `${id}: ${provider.id}/${hostModel} is release ${row.release_date}, the maker's is ${makerRow.release_date}; a route must serve the release the id names, and both rows need a release date`,
      );
    }
    const problem = unservableReason(row);
    if (problem || !row.cost || !row.limit || !row.modalities) {
      throw new Error(`${provider.id}/${hostModel}: ${problem ?? "models.dev lists no price"}`);
    }
    const facts = factsOf(provider, hostModel);
    const assignments = provider.models[hostModel]?.promptHints;
    if (assignments) {
      promptHintsByModel.set(
        id,
        PROMPT_HINT_NAMES.filter((name) => assignments[name] !== undefined),
      );
    }
    const tokenizer = (makerProvider ? factsOf(makerProvider, id) : facts).tokenizer;
    if (!tokenizer) throw new Error(`${id}: model-data.json gives it no tokenizer`);
    if (!facts.promptCache) {
      throw new Error(`${provider.id}/${hostModel}: model-data.json gives it no promptCache`);
    }
    const providerCost = providerCostOf(snapshot, provider, hostModel, row.cost);
    const gaps = writerPriceGaps(id, entry.price, providerCost.schedule);
    if (gaps.length > 0) throw new Error(gaps.join("\n"));
    return {
      model: {
        id,
        maker: family.maker,
        family: family.id,
        tier: family.tier,
        newest: newestIds.has(id),
        tokenizer: tokenizer.value,
        displayName: names.get(id) as string,
        ...(makerRow.release_date === undefined ? {} : { releaseDate: makerRow.release_date }),
        contextWindow: row.limit.context,
        maxOutputTokens: facts.maxOutputTokens?.value ?? row.limit.output,
        inputModalities: row.modalities.input,
        ...(facts.maxLinkBytes ? { maxLinkBytes: facts.maxLinkBytes.value } : {}),
        ...(facts.mediaLimits ? { mediaLimits: facts.mediaLimits.value } : {}),
        ...(facts.projectToolSchema ? { projectToolSchema: true as const } : {}),
        ...(facts.functionCallIds ? { functionCallIds: true as const } : {}),
        reasoning: toReasoning(row, facts.thinksByDefault !== undefined),
      },
      writerPrice: entry.price,
      providerCost,
      promptCache: facts.promptCache.value,
    } satisfies RegisteredOffering;
  });

  const providers = PROVIDERS.map(
    (row): RegisteredProvider => ({
      id: row.id,
      adapter: row.adapter,
      apiKeyEnv: row.apiKeyEnv,
      ...(row.baseUrl === undefined ? {} : { baseUrl: row.baseUrl }),
      ...(row.imageLinks ? { imageLinks: true as const } : {}),
      ...(row.continuousUsageStats ? { continuousUsageStats: true as const } : {}),
      offerings: offerings.filter((offering) => offering.providerCost.host === row.id),
    }),
  ).filter((provider) => provider.offerings.length > 0);

  const picker = [...names.values()];
  const repeated = picker.find((name, at) => picker.indexOf(name) !== at);
  if (repeated !== undefined) {
    const clash = [...names].filter(([, name]) => name === repeated).map(([id]) => id);
    throw new Error(`Two models are named "${repeated}" in the picker: ${clash.join(", ")}`);
  }
  if (!(DEFAULT_MODEL_ID in CATALOG_MODELS)) {
    throw new Error(
      `model-catalog.json has no models entry for the default model ${DEFAULT_MODEL_ID}`,
    );
  }
  if (!(COMPACTION_SUMMARIZER_MODEL_ID in CATALOG_MODELS)) {
    throw new Error(
      `model-catalog.json has no models entry for the compaction summarizer model ${COMPACTION_SUMMARIZER_MODEL_ID}`,
    );
  }
  return {
    providers,
    defaultModel: DEFAULT_MODEL_ID,
    compactionSummarizerModel: COMPACTION_SUMMARIZER_MODEL_ID,
    promptHintsByModel,
  };
}

const RATE_FIELDS = ["input", "output", "cache_read", "cache_write", "cache_write_long"] as const;

function scheduleProblem(label: string, schedule: PriceSchedule): string | undefined {
  const steps = schedule.tiers ?? [];
  for (const rates of [schedule, ...steps]) {
    const bad = RATE_FIELDS.find(
      (rate) => rates[rate] !== undefined && !(Number.isFinite(rates[rate]) && rates[rate] >= 0),
    );
    if (bad) return `${label} has a ${bad} rate that is not a finite non-negative number`;
  }
  const sizes = steps.map((step) => step.tier.size);
  if (sizes.some((size, at) => !Number.isFinite(size) || (at > 0 && size <= sizes[at - 1]))) {
    return `${label} has input tiers that do not ascend`;
  }
  return undefined;
}

export function validateModelRegistry(registry: ModelRegistry): void {
  for (const offering of registry.providers.flatMap((provider) => provider.offerings)) {
    const { model, writerPrice } = offering;
    const problem =
      scheduleProblem(`The writer price of ${model.id}`, writerPrice) ??
      scheduleProblem(
        `The provider cost of ${model.id} on ${offering.providerCost.host}`,
        offering.providerCost.schedule,
      );
    if (problem) throw new Error(problem);
    const sizes = (writerPrice.tiers ?? []).map((step) => step.tier.size);
    if (
      sizes.some((size, at) => size >= model.contextWindow || (at > 0 && size <= sizes[at - 1]))
    ) {
      throw new Error(
        `Input pricing tiers for ${model.id} must ascend and sit below its context window`,
      );
    }
    const { shortTtlSeconds, longTtlSeconds } = offering.promptCache;
    if ((shortTtlSeconds === null) !== (longTtlSeconds === null)) {
      throw new Error(`Prompt cache lifetimes for ${model.id} must both be set or both be null`);
    }
    if (shortTtlSeconds !== null && longTtlSeconds !== null) {
      if (longTtlSeconds < shortTtlSeconds) {
        throw new Error(
          `Long prompt cache TTL for ${model.id} must not be shorter than its short TTL`,
        );
      }
      if (
        longTtlSeconds !== shortTtlSeconds &&
        writerPrice.cache_write !== undefined &&
        writerPrice.cache_write_long === undefined
      ) {
        throw new Error(
          `${model.id} has two cache lifetimes and a cache-write price but no long cache-write price`,
        );
      }
    }
  }
}

function toModelInfo(provider: RegisteredProvider, offering: RegisteredOffering): ProviderModel {
  const { model, providerCost } = offering;
  return {
    id: model.id,
    ...(providerCost.hostModel === model.id ? {} : { providerModelId: providerCost.hostModel }),
    provider: provider.id,
    displayName: model.displayName,
    tokenizer: model.tokenizer,
    contextWindow: model.contextWindow,
    maxOutputTokens: model.maxOutputTokens,
    ...(model.projectToolSchema ? { projectToolSchema: true as const } : {}),
    ...(model.functionCallIds ? { functionCallIds: true as const } : {}),
    promptCache: offering.promptCache,
    reasoning: model.reasoning,
    inputModalities: model.inputModalities,
    ...(model.maxLinkBytes === undefined ? {} : { maxLinkBytes: model.maxLinkBytes }),
    ...(model.mediaLimits === undefined ? {} : { mediaLimits: model.mediaLimits }),
  };
}

export function toProviderConfig(entry: RegisteredProvider): ProviderConfig {
  return {
    id: entry.id,
    adapter: entry.adapter,
    baseUrl: entry.baseUrl,
    ...(entry.imageLinks ? { imageLinks: true as const } : {}),
    ...(entry.continuousUsageStats ? { continuousUsageStats: true as const } : {}),
    models: entry.offerings.map((offering) => toModelInfo(entry, offering)),
  };
}

/** The one gate for a snapshot: boot and `models:refresh` both refuse what this throws on. */
export function compileModelRegistry(snapshot: ModelsSnapshot): ModelRegistry {
  const gaps = modelDataGaps(snapshot);
  if (gaps.length > 0) throw new Error(gaps.join("\n"));
  const registry = buildModelRegistry(snapshot);
  validateModelRegistry(registry);
  for (const provider of registry.providers) assertModelsOnWire(toProviderConfig(provider));
  return registry;
}
