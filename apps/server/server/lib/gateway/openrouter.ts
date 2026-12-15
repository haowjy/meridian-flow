import { effortLevels } from "@meridian-flow/mars-schema";
import {
  createGateway,
  DEFAULT_ATTEMPT_CEILING_MS,
  DEFAULT_ATTEMPT_STALL_MS,
  type Gateway,
  type InputModality,
  type MediaLimits,
  type ProviderModel,
} from "@meridian-flow/runtime/gateway";
import { OPENROUTER_BASE_URL, openrouterSlugFor } from "../../shared/model-availability.js";
import type { ModelRegistry } from "./registry-build.js";

/**
 * OpenRouter does not auto-resize oversized images and returns 400 `image_too_large`.
 * Apply a conservative pre-flight cap so `fitMedia` sends resized previews when needed.
 */
export const OPENROUTER_DEFAULT_IMAGE_LIMITS: MediaLimits = {
  maxSide: 2048,
  maxImageBytes: 7_500_000,
};

function mergeOpenRouterImageLimits(base?: MediaLimits): MediaLimits {
  if (!base) return { ...OPENROUTER_DEFAULT_IMAGE_LIMITS };
  return {
    ...base,
    maxSide:
      base.maxSide !== undefined
        ? Math.min(base.maxSide, OPENROUTER_DEFAULT_IMAGE_LIMITS.maxSide as number)
        : OPENROUTER_DEFAULT_IMAGE_LIMITS.maxSide,
    maxImageBytes:
      base.maxImageBytes !== undefined
        ? Math.min(base.maxImageBytes, OPENROUTER_DEFAULT_IMAGE_LIMITS.maxImageBytes as number)
        : OPENROUTER_DEFAULT_IMAGE_LIMITS.maxImageBytes,
  };
}

export function createOpenRouterGateway(
  registry: ModelRegistry,
  options?: {
    baseUrl?: string;
    attemptStallMs?: number;
    attemptCeilingMs?: number;
  },
): Gateway {
  const models: ProviderModel[] = [];
  for (const provider of registry.providers) {
    for (const offering of provider.offerings) {
      const { model } = offering;
      const slug = openrouterSlugFor(model.id, model.maker);
      if (!slug) continue;
      const inputModalities: readonly InputModality[] = model.inputModalities.includes("pdf")
        ? model.inputModalities
        : [...model.inputModalities, "pdf"];
      models.push({
        id: model.id,
        providerModelId: slug,
        provider: "openrouter",
        displayName: model.displayName,
        tokenizer: model.tokenizer,
        contextWindow: model.contextWindow,
        maxOutputTokens: model.maxOutputTokens,
        // OpenAI-compatible wire does not emit cache_control yet; mark TTLs unknown so prediction reads cold.
        promptCache: { kind: "automatic", shortTtlSeconds: null, longTtlSeconds: null },
        reasoning: model.reasoning,
        inputModalities,
        ...(model.maxLinkBytes !== undefined ? { maxLinkBytes: model.maxLinkBytes } : {}),
        mediaLimits: mergeOpenRouterImageLimits(model.mediaLimits),
      });
    }
  }

  return createGateway({
    providers: [
      {
        id: "openrouter",
        adapter: "openai-compatible",
        baseUrl: options?.baseUrl ?? OPENROUTER_BASE_URL,
        imageLinks: true,
        headers: {
          "HTTP-Referer": "https://meridianflow.com",
          "X-Title": "Meridian Flow",
        },
        models,
      },
    ],
    reasoningLevels: effortLevels(),
    attemptStallMs: options?.attemptStallMs ?? DEFAULT_ATTEMPT_STALL_MS,
    attemptCeilingMs: options?.attemptCeilingMs ?? DEFAULT_ATTEMPT_CEILING_MS,
    retry: { maxAttempts: 3, initialDelayMs: 500, maxDelayMs: 8_000 },
  });
}
