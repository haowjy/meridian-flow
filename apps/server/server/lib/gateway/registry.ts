import type { GatewayConfig, ProviderConfig, ProviderModel } from "@meridian-flow/runtime/gateway";
import {
  createLayeredTokenRateSource,
  MOCK_FIXTURE_TOKEN_RATES,
  type ModelTokenRate,
  type ModelTokenRateSource,
  type PriceSchedule,
} from "../../domains/runtime/costing/pricing.js";
import type { ModelFor } from "../../domains/runtime/spawn/resolve-child-invocation.js";
import snapshotJson from "./models-snapshot.json" with { type: "json" };
import {
  buildModelRegistry,
  type ModelRegistry,
  type ModelsSnapshot,
  modelDataGaps,
  type RegisteredOffering,
  type RegisteredProvider,
} from "./registry-build.js";

function assertNoModelDataGaps(snapshot: ModelsSnapshot): void {
  const gaps = modelDataGaps(snapshot);
  if (gaps.length > 0) throw new Error(gaps.join("\n"));
}

assertNoModelDataGaps(snapshotJson as ModelsSnapshot);
export const MODEL_REGISTRY: ModelRegistry = buildModelRegistry(snapshotJson as ModelsSnapshot);

export function compactionSummarizerModel(configured: string | undefined): string {
  const model = configured ?? MODEL_REGISTRY.compactionSummarizerModel;
  if (
    !MODEL_REGISTRY.providers.some((provider) =>
      provider.offerings.some((offering) => offering.model.id === model),
    )
  ) {
    throw new Error(`Unknown compaction summarizer model: ${model}`);
  }
  return model;
}

export function resolveModelName(name: string, available: readonly { id: string }[]): string {
  const ids = new Set(available.map((model) => model.id));
  const found = MODEL_REGISTRY.providers
    .flatMap((provider) => provider.offerings)
    .find(({ model }) => model.displayName === name && ids.has(model.id));
  return found?.model.id ?? name;
}

export function modelFor(gateway: {
  getDefaultModel(): string | undefined;
  listModels(): readonly { id: string }[];
}): ModelFor {
  function name(named: string): string;
  function name(named?: string): string | undefined;
  function name(named?: string): string | undefined {
    return named === undefined
      ? gateway.getDefaultModel()
      : resolveModelName(named, gateway.listModels());
  }
  return name;
}

/** The first input size at which the writer price steps up: where a chat compacts before. */
function inputTierTokens(price: PriceSchedule): number | undefined {
  return price.tiers && Math.min(...price.tiers.map((step) => step.tier.size));
}

export function validateModelRegistry(registry: ModelRegistry): void {
  for (const offering of registry.providers.flatMap((provider) => provider.offerings)) {
    const { model, writerPrice } = offering;
    const tier = inputTierTokens(writerPrice);
    if (
      tier !== undefined &&
      (!Number.isFinite(tier) || tier <= 0 || tier >= model.contextWindow)
    ) {
      throw new Error(
        `Input pricing tier for ${model.id} must be positive and below its context window`,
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

validateModelRegistry(MODEL_REGISTRY);

export function hasRealApiKey(key: string | undefined): boolean {
  return Boolean(key && key.length > 0 && !key.startsWith("dev-"));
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
    inputTierTokens: inputTierTokens(offering.writerPrice),
    maxOutputTokens: model.maxOutputTokens,
    ...(model.projectToolSchema ? { projectToolSchema: true as const } : {}),
    ...(model.functionCallIds ? { functionCallIds: true as const } : {}),
    promptCache: offering.promptCache,
    reasoning: model.reasoning,
    inputModalities: model.inputModalities,
    ...(model.maxLinkBytes === undefined ? {} : { maxLinkBytes: model.maxLinkBytes }),
  };
}

function toProviderConfig(entry: RegisteredProvider): ProviderConfig {
  return {
    id: entry.id,
    adapter: entry.adapter,
    baseUrl: entry.baseUrl,
    models: entry.offerings.map((offering) => toModelInfo(entry, offering)),
  };
}

export function registryProviderConfigs(registry: ModelRegistry): ProviderConfig[] {
  return registry.providers.map(toProviderConfig);
}

export function buildFromRegistry(
  registry: ModelRegistry,
  env: Readonly<Record<string, string | number | undefined>>,
): Pick<GatewayConfig, "providers" | "defaultModel"> {
  validateModelRegistry(registry);
  const providers: ProviderConfig[] = [];

  for (const entry of registry.providers) {
    const apiKey = env[entry.apiKeyEnv];
    if (typeof apiKey !== "string" || !hasRealApiKey(apiKey)) continue;
    providers.push({ ...toProviderConfig(entry), auth: { apiKey } });
  }

  const enabledModelIds = new Set(
    providers.flatMap((provider) => provider.models.map((model) => model.id)),
  );
  const defaultModel = enabledModelIds.has(registry.defaultModel)
    ? registry.defaultModel
    : undefined;

  return { providers, defaultModel };
}

export function extractPinnedRates(registry: ModelRegistry): ModelTokenRate[] {
  return registry.providers.flatMap((provider) =>
    provider.offerings.map(({ model, writerPrice, providerCost }) => ({
      provider: provider.id,
      model: model.id,
      writer: writerPrice,
      writerSource: "Flow writer price (model-catalog.json)",
      providerCost,
    })),
  );
}

export function registryTokenRateSource(): ModelTokenRateSource {
  return createLayeredTokenRateSource({
    pinnedRates: extractPinnedRates(MODEL_REGISTRY),
    overrideRates: MOCK_FIXTURE_TOKEN_RATES,
  });
}
