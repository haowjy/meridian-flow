import type { Gateway, GatewayConfig, ProviderConfig } from "@meridian-flow/runtime/gateway";
import {
  createLayeredTokenRateSource,
  MOCK_FIXTURE_TOKEN_RATES,
  type ModelTokenRate,
  type ModelTokenRateSource,
} from "../../domains/runtime/costing/pricing.js";
import type { ModelFor } from "../../domains/runtime/spawn/resolve-child-invocation.js";
import snapshotJson from "./models-snapshot.json" with { type: "json" };
import {
  compileModelRegistry,
  type ModelRegistry,
  type ModelsSnapshot,
  toProviderConfig,
} from "./registry-build.js";

export const MODEL_REGISTRY: ModelRegistry = compileModelRegistry(snapshotJson as ModelsSnapshot);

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

export function promptHintsFor(modelId: string | undefined) {
  return (modelId === undefined ? undefined : MODEL_REGISTRY.promptHintsByModel.get(modelId)) ?? [];
}

export function modelFor(gateway: {
  getDefaultModel(): string | undefined;
  listModels(): readonly { id: string }[];
}): ModelFor {
  function name(named: string): string;
  function name(named?: string): string | undefined;
  function name(named?: string): string | undefined {
    const fallback = gateway.getDefaultModel();
    if (named === undefined) return fallback;
    const models = gateway.listModels();
    const resolved = resolveModelName(named, models);
    return models.some((model) => model.id === resolved) ? resolved : (fallback ?? resolved);
  }
  return name;
}

export function agentModelUnavailableReasons(
  gateway: Pick<Gateway, "listModels">,
  model: string,
): string[] {
  if (!gateway.listModels().some((item) => item.id === model)) {
    return [`The model ${model} isn't available.`];
  }
  return [];
}

export function hasRealApiKey(key: string | undefined): boolean {
  return Boolean(key && key.length > 0 && !key.startsWith("dev-"));
}

export function buildFromRegistry(
  registry: ModelRegistry,
  env: Readonly<Record<string, string | number | undefined>>,
): Pick<GatewayConfig, "providers" | "defaultModel"> {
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
