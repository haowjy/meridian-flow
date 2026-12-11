import type { Gateway, GatewayConfig, ProviderConfig } from "@meridian-flow/runtime/gateway";
import type { AgentModels } from "../../domains/packages/index.js";
import {
  createLayeredTokenRateSource,
  MOCK_FIXTURE_TOKEN_RATES,
  type ModelTokenRate,
  type ModelTokenRateSource,
} from "../../domains/runtime/costing/pricing.js";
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

export const registeredModels = new Map(
  MODEL_REGISTRY.providers.flatMap((provider) =>
    provider.offerings.map(({ model }) => [model.id, model] as const),
  ),
);

function pickerModel<T extends { id: string; displayName?: string }>(model: T) {
  return registeredModels.get(model.id) ?? model;
}

export function offeredModelRows(gateway: {
  listModels(): readonly { id: string; displayName: string }[];
}) {
  return gateway.listModels().map(pickerModel);
}

export function modelAliases(
  available: readonly { id: string; displayName: string }[],
): Record<string, string> {
  const aliases = new Map<string, string>();
  for (const model of available) {
    const { displayName, id } = pickerModel(model);
    if (displayName !== id && !aliases.has(displayName)) aliases.set(displayName, id);
  }
  return Object.fromEntries(aliases);
}

export function resolveModelName(
  name: string,
  available: readonly { id: string; displayName?: string }[],
): string {
  return available.find((model) => pickerModel(model).displayName === name)?.id ?? name;
}

export function promptHintsFor(modelId: string | undefined) {
  return (modelId === undefined ? undefined : MODEL_REGISTRY.promptHintsByModel.get(modelId)) ?? [];
}

export function modelFor(gateway: {
  getDefaultModel(): string | undefined;
  listModels(): readonly { id: string; displayName?: string }[];
}): AgentModels["modelFor"] {
  return (named) =>
    named === undefined ? gateway.getDefaultModel() : resolveModelName(named, gateway.listModels());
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

export function registryTokenRateSource(
  extraOverrideRates: readonly ModelTokenRate[] = [],
): ModelTokenRateSource {
  return createLayeredTokenRateSource({
    pinnedRates: extractPinnedRates(MODEL_REGISTRY),
    overrideRates: [...MOCK_FIXTURE_TOKEN_RATES, ...extraOverrideRates],
  });
}
