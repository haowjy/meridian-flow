import type { UserId } from "@meridian/contracts";
import type { Gateway, ProviderConfig } from "@meridian-flow/runtime/gateway";
import type { AgentModels } from "../../domains/packages/index.js";
import {
  createLayeredTokenRateSource,
  MOCK_FIXTURE_TOKEN_RATES,
  type ModelTokenRate,
  type ModelTokenRateSource,
} from "../../domains/runtime/costing/pricing.js";
import { isModelUsableForWriter } from "../../shared/model-availability.js";
import snapshotJson from "./models-snapshot.json" with { type: "json" };
import { openrouterSlugFor } from "./openrouter.js";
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

export function isOpenRouterSupportedModel(modelId: string | undefined): boolean {
  if (!modelId) return false;
  return openrouterSlugFor(modelId, registeredModels.get(modelId)?.maker) !== null;
}

function pickerModel<T extends { id: string; displayName?: string }>(model: T) {
  return registeredModels.get(model.id) ?? model;
}

export function offeredModelRows(
  gateway: {
    listModels(): readonly { id: string; displayName: string; provider?: string }[];
  },
  flowBackedProviders: ReadonlySet<string>,
  activeByoProviders?: ReadonlySet<string>,
) {
  return gateway
    .listModels()
    .filter(
      (model) =>
        !model.provider ||
        isModelUsableForWriter(
          { id: model.id, provider: model.provider },
          flowBackedProviders,
          activeByoProviders,
          isOpenRouterSupportedModel,
        ),
    )
    .map(pickerModel);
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
  flowBackedProviders: ReadonlySet<string>,
  activeByoProviders?: ReadonlySet<string>,
): string[] {
  const found = gateway.listModels().find((item) => item.id === model);
  if (!found) {
    return [`The model ${model} isn't available.`];
  }
  if (
    !isModelUsableForWriter(
      found,
      flowBackedProviders,
      activeByoProviders,
      isOpenRouterSupportedModel,
    )
  ) {
    return [`The model ${model} isn't available without your own API key.`];
  }
  return [];
}

export interface WriterModelAvailability {
  activeByoProviders(userId: UserId): Promise<ReadonlySet<string>>;
  forActiveByoProviders(activeByoProviders: ReadonlySet<string>): AgentModels;
  forUser(userId: UserId): Promise<AgentModels>;
  isUsable(
    model: { id?: string; provider: string } | undefined,
    activeByoProviders?: ReadonlySet<string>,
  ): boolean;
}

export function createWriterModelAvailability(input: {
  gateway: Pick<Gateway, "getDefaultModel" | "listModels">;
  flowBackedProviders: ReadonlySet<string>;
  activeByoProvidersFor(userId: UserId): Promise<ReadonlySet<string>>;
}): WriterModelAvailability {
  const resolveModelNameFor = modelFor(input.gateway);
  const forActiveByoProviders = (activeByo: ReadonlySet<string>): AgentModels => ({
    modelFor: resolveModelNameFor,
    offeredModels: offeredModelRows(input.gateway, input.flowBackedProviders, activeByo),
    modelUnavailable: (model) =>
      agentModelUnavailableReasons(input.gateway, model, input.flowBackedProviders, activeByo),
  });
  return {
    activeByoProviders: (userId) => input.activeByoProvidersFor(userId),
    forActiveByoProviders,
    async forUser(userId): Promise<AgentModels> {
      return forActiveByoProviders(await input.activeByoProvidersFor(userId));
    },
    isUsable(model, activeByoProviders) {
      return isModelUsableForWriter(
        model,
        input.flowBackedProviders,
        activeByoProviders,
        isOpenRouterSupportedModel,
      );
    },
  };
}

export function hasRealApiKey(key: string | undefined): boolean {
  return Boolean(key && key.length > 0 && !key.startsWith("dev-"));
}

export interface BuiltRegistryProviders {
  providers: ProviderConfig[];
  defaultModel: string | undefined;
  flowBackedProviders: Set<string>;
}

const BYO_DIRECT_GATEWAY_PROVIDERS = new Set(["anthropic", "openai", "gemini"]);

export function buildFromRegistry(
  registry: ModelRegistry,
  env: Readonly<Record<string, string | number | undefined>>,
  options?: { anthropicBaseUrl?: string },
): BuiltRegistryProviders {
  const providers: ProviderConfig[] = [];
  const flowBackedProviders = new Set<string>();

  for (const entry of registry.providers) {
    const apiKey = env[entry.apiKeyEnv];
    const baseConfig = toProviderConfig(entry);
    const config =
      entry.id === "anthropic" && options?.anthropicBaseUrl
        ? { ...baseConfig, baseUrl: options.anthropicBaseUrl }
        : baseConfig;
    if (typeof apiKey === "string" && hasRealApiKey(apiKey)) {
      providers.push({ ...config, auth: { apiKey } });
      flowBackedProviders.add(entry.id);
    } else if (BYO_DIRECT_GATEWAY_PROVIDERS.has(entry.id)) {
      // Register direct BYO providers without Flow auth so writers with their own API keys can dispatch.
      providers.push(config);
    }
  }

  const flowBackedModelIds = new Set(
    providers
      .filter((provider) => flowBackedProviders.has(provider.id))
      .flatMap((provider) => provider.models.map((model) => model.id)),
  );
  const defaultModel = flowBackedModelIds.has(registry.defaultModel)
    ? registry.defaultModel
    : undefined;

  return { providers, defaultModel, flowBackedProviders };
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
