import {
  DEFAULT_ATTEMPT_CEILING_MS,
  DEFAULT_ATTEMPT_STALL_MS,
  type GatewayConfig,
  type ProviderConfig,
} from "@meridian-flow/runtime/gateway";
import { type BuiltRegistryProviders, buildFromRegistry, MODEL_REGISTRY } from "./registry.js";
import { toProviderConfig } from "./registry-build.js";

export interface GatewayEnvInput {
  MODEL_PROVIDER?: string;
  MOCK_MODEL_RESPONSE?: string;
  MODEL_CALL_TIMEOUT_MS?: string | number;
  MODEL_CALL_STALL_MS?: string | number;
  LIVE_TEST_MODEL?: string;
  FLOW_ANTHROPIC_BASE_URL?: string;
  NODE_ENV?: string;
  APP_ENV?: string;
  [providerApiKeyEnv: string]: string | number | undefined;
}

export function parseEnvMs(value: string | number | undefined): number | undefined {
  if (value === undefined || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function buildProviderConfigs(
  env: GatewayEnvInput,
  options?: { anthropicBaseUrl?: string },
): BuiltRegistryProviders {
  if (env.MODEL_PROVIDER === "mock") {
    const providers: ProviderConfig[] = [];
    if (options?.anthropicBaseUrl) {
      const anthropic = MODEL_REGISTRY.providers.find((entry) => entry.id === "anthropic");
      if (anthropic) {
        providers.push({ ...toProviderConfig(anthropic), baseUrl: options.anthropicBaseUrl });
      }
    }
    return { providers, defaultModel: undefined, flowBackedProviders: new Set() };
  }

  return buildFromRegistry(MODEL_REGISTRY, env, options);
}

export function defaultGatewayOptions(
  providers: ProviderConfig[],
  defaultModel?: string,
  flowBackedProviders?: ReadonlySet<string>,
): Pick<GatewayConfig, "defaultModel" | "retry" | "attemptStallMs" | "attemptCeilingMs"> {
  const fallbackProvider = flowBackedProviders
    ? providers.find((provider) => flowBackedProviders.has(provider.id))
    : providers[0];
  return {
    defaultModel: defaultModel ?? fallbackProvider?.models[0]?.id,
    attemptStallMs: DEFAULT_ATTEMPT_STALL_MS,
    attemptCeilingMs: DEFAULT_ATTEMPT_CEILING_MS,
    retry: { maxAttempts: 3, initialDelayMs: 500, maxDelayMs: 8_000 },
  };
}
