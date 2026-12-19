import type { AiProviderId } from "@meridian/contracts/providers";

export type DirectByoProviderId = Exclude<AiProviderId, "openrouter">;

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const GATEWAY_PROVIDER_BY_BYO: Readonly<Record<DirectByoProviderId, string>> = {
  anthropic: "anthropic",
  openai: "openai",
  google: "gemini",
};

const BYO_PROVIDER_BY_GATEWAY: Readonly<Record<string, DirectByoProviderId>> = Object.fromEntries(
  Object.entries(GATEWAY_PROVIDER_BY_BYO).map(([byo, gateway]) => [gateway, byo]),
) as Record<string, DirectByoProviderId>;

export const BYO_DIRECT_GATEWAY_PROVIDERS: ReadonlySet<string> = new Set(
  Object.values(GATEWAY_PROVIDER_BY_BYO),
);

export function gatewayProviderForByo(provider: DirectByoProviderId): string {
  return GATEWAY_PROVIDER_BY_BYO[provider];
}

export function byoProviderForGatewayProvider(gatewayProvider: string): DirectByoProviderId | null {
  return BYO_PROVIDER_BY_GATEWAY[gatewayProvider] ?? null;
}

export function directByoProviderForMaker(maker: string | undefined): DirectByoProviderId | null {
  if (!maker) return null;
  return maker in GATEWAY_PROVIDER_BY_BYO ? (maker as DirectByoProviderId) : null;
}

/** Explicit OpenRouter slugs for catalog models whose Flow ID differs from `${maker}/${id}`. */
const EXPLICIT_OPENROUTER_SLUGS: Readonly<Record<string, string>> = {
  "deepseek-flash": "deepseek/deepseek-v4.1-flash-1214",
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
  if (maker === "xai") {
    return `x-ai/${modelId}`;
  }
  return null;
}

export function byoProviderFor(
  model: { id?: string; provider?: string; maker?: string },
  activeProviders: ReadonlySet<AiProviderId>,
): AiProviderId | null {
  if (activeProviders.size === 0) return null;
  const direct =
    directByoProviderForMaker(model.maker) ??
    (model.provider ? byoProviderForGatewayProvider(model.provider) : null);
  if (direct && activeProviders.has(direct)) return direct;
  if (activeProviders.has("openrouter") && openrouterSlugFor(model.id, model.maker) !== null) {
    return "openrouter";
  }
  return null;
}

export function isModelUsableForWriter(
  model: { id?: string; provider: string; maker?: string } | undefined,
  flowBackedProviders: ReadonlySet<string>,
  activeByoProviders?: ReadonlySet<AiProviderId>,
): boolean {
  if (!model) return false;
  if (flowBackedProviders.has(model.provider)) return true;
  if (!activeByoProviders || activeByoProviders.size === 0) return false;
  return byoProviderFor(model, activeByoProviders) !== null;
}
