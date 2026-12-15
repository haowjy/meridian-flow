import type { AiProviderId } from "@meridian/contracts/providers";

export type DirectByoProviderId = Exclude<AiProviderId, "openrouter">;

const GATEWAY_PROVIDER_BY_BYO: Record<DirectByoProviderId, string> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
};

const BYO_PROVIDER_BY_GATEWAY: Readonly<Record<string, DirectByoProviderId>> = {
  anthropic: "anthropic",
  openai: "openai",
  gemini: "google",
};

export function gatewayProviderForByo(provider: DirectByoProviderId): string {
  return GATEWAY_PROVIDER_BY_BYO[provider];
}

export function byoProviderForGatewayProvider(gatewayProvider: string): DirectByoProviderId | null {
  return BYO_PROVIDER_BY_GATEWAY[gatewayProvider] ?? null;
}

/** Explicit OpenRouter slugs for catalog models whose Flow ID differs from `${maker}/${id}`. */
const EXPLICIT_OPENROUTER_SLUGS: Readonly<Record<string, string>> = {
  "deepseek-flash": "deepseek/deepseek-v4.1-flash-1017",
  "hy4-flash": "tencent/hy4-flash",
};

export function openrouterSlugFor(modelId: string | undefined, maker?: string): string | null {
  if (!modelId) return null;
  const explicit = EXPLICIT_OPENROUTER_SLUGS[modelId];
  if (explicit) return explicit;
  if (modelId.includes("/")) return modelId;
  if (!maker) return null;
  if (maker === "anthropic") {
    return `anthropic/${modelId.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`;
  }
  if (maker === "openai" || maker === "google" || maker === "deepseek") {
    return `${maker}/${modelId}`;
  }
  return null;
}

export function isModelUsableForWriter(
  model: { id?: string; provider: string } | undefined,
  flowBackedProviders: ReadonlySet<string>,
  activeByoProviders?: ReadonlySet<string>,
  isOpenRouterModel?: (modelId: string | undefined) => boolean,
): boolean {
  if (!model) return false;
  if (flowBackedProviders.has(model.provider)) return true;
  if (!activeByoProviders || activeByoProviders.size === 0) return false;
  const direct = byoProviderForGatewayProvider(model.provider);
  if (direct && activeByoProviders.has(direct)) return true;
  if (activeByoProviders.has(model.provider)) return true;
  if (
    activeByoProviders.has("openrouter") &&
    model.provider !== "mock" &&
    (isOpenRouterModel ? isOpenRouterModel(model.id) : true)
  ) {
    return true;
  }
  return false;
}
