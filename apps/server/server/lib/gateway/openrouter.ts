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
import type { MediaModel } from "../../domains/runtime/loop/media-context.js";
import { openrouterSlugFor } from "../../shared/model-availability.js";
import type { ModelRegistry } from "./registry-build.js";

export { openrouterSlugFor };

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

/**
 * OpenRouter does not auto-resize oversized images and returns 400 `image_too_large`.
 * Apply a conservative pre-flight cap so `fitMedia` sends resized previews when needed.
 */
export const OPENROUTER_DEFAULT_IMAGE_LIMITS: MediaLimits = {
  maxSide: 2048,
  maxImageBytes: 7_500_000,
};

const OPENROUTER_MODELS_TIMEOUT_MS = 5_000;
const OPENROUTER_MODELS_TTL_MS = 15 * 60 * 1_000;
const ALL_MODALITIES: readonly InputModality[] = ["text", "image", "pdf", "audio", "video"];
const KNOWN_MODALITIES = new Set<InputModality>(ALL_MODALITIES);

export function mapOpenRouterInputModalities(raw: readonly string[] | undefined): InputModality[] {
  if (!raw || raw.length === 0) return ["text"];
  const mapped = new Set<InputModality>();
  for (const item of raw) {
    const normalized = item === "file" ? "pdf" : item;
    if (KNOWN_MODALITIES.has(normalized as InputModality)) {
      mapped.add(normalized as InputModality);
    }
  }
  return mapped.size > 0 ? [...mapped] : ["text"];
}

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

/**
 * Build the MediaModel used by `fitMedia` when a request dispatches through OpenRouter:
 * - Uses OpenRouter's live `architecture.input_modalities` when available (mapping `"file"` -> `"pdf"`).
 * - Always allows `"pdf"` because OpenRouter's `file-parser` handles PDFs for any model.
 * - Falls back to permissive passthrough for unknown/custom model slugs or when the catalog fetch fails.
 * - Keeps conservative image resize limits so oversized images are resized pre-flight.
 */
export function buildOpenRouterMediaModel(
  baseModel: MediaModel | null,
  slug: string,
  liveModalities: readonly InputModality[] | null,
): MediaModel {
  const inputModalities: readonly InputModality[] = liveModalities
    ? liveModalities.includes("pdf")
      ? liveModalities
      : [...liveModalities, "pdf"]
    : ALL_MODALITIES;

  return {
    id: baseModel?.id ?? slug,
    wire: "openai-compatible",
    imageLinks: true,
    inputModalities,
    contextWindow: baseModel?.contextWindow ?? 128_000,
    ...(baseModel?.maxLinkBytes !== undefined ? { maxLinkBytes: baseModel.maxLinkBytes } : {}),
    mediaLimits: mergeOpenRouterImageLimits(baseModel?.mediaLimits),
  };
}

export interface OpenRouterModalitiesCache {
  getModalities(slug: string): Promise<readonly InputModality[] | null>;
}

export function createOpenRouterModalitiesCache(options?: {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  ttlMs?: number;
}): OpenRouterModalitiesCache {
  const baseUrl = (options?.baseUrl ?? OPENROUTER_BASE_URL).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  const ttlMs = options?.ttlMs ?? OPENROUTER_MODELS_TTL_MS;

  let cached: { fetchedAt: number; bySlug: Map<string, readonly InputModality[]> } | null = null;
  let inflight: Promise<Map<string, readonly InputModality[]> | null> | null = null;

  async function loadCatalog(): Promise<Map<string, readonly InputModality[]> | null> {
    if (cached && Date.now() - cached.fetchedAt < ttlMs) {
      return cached.bySlug;
    }
    if (!inflight) {
      inflight = (async () => {
        try {
          const response = await fetchFn(`${baseUrl}/models`, {
            method: "GET",
            signal: AbortSignal.timeout(OPENROUTER_MODELS_TIMEOUT_MS),
          });
          if (!response.ok) {
            await response.body?.cancel();
            return cached?.bySlug ?? null;
          }
          const json = (await response.json()) as {
            data?: Array<{
              id?: unknown;
              architecture?: { input_modalities?: unknown };
            }>;
          };
          const bySlug = new Map<string, readonly InputModality[]>();
          if (Array.isArray(json?.data)) {
            for (const entry of json.data) {
              if (typeof entry?.id !== "string") continue;
              const rawModalities = entry.architecture?.input_modalities;
              if (!Array.isArray(rawModalities)) continue;
              const strings = rawModalities.filter(
                (item): item is string => typeof item === "string",
              );
              bySlug.set(entry.id, mapOpenRouterInputModalities(strings));
            }
          }
          cached = { fetchedAt: Date.now(), bySlug };
          return bySlug;
        } catch {
          return cached?.bySlug ?? null;
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  }

  return {
    async getModalities(slug: string): Promise<readonly InputModality[] | null> {
      const catalog = await loadCatalog();
      return catalog?.get(slug) ?? null;
    },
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
