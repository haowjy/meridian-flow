import type { JsonValue, ProviderErrorResponse } from "@meridian-flow/runtime/gateway/shapes";
import { z } from "zod";
import { AI_PROVIDERS, type AiProviderId } from "../providers/index.js";

const ProviderErrorResponseCodec: z.ZodType<ProviderErrorResponse> = z.object({
  status: z.number().int().nullable(),
  message: z.string(),
});

export function replyProviderError(
  metadata: JsonValue | null | undefined,
): ProviderErrorResponse | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  return ProviderErrorResponseCodec.safeParse(metadata.providerError).data ?? null;
}

export function isProviderDeclined(metadata: JsonValue | null | undefined): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return false;
  return metadata.retryable === false && replyProviderError(metadata) !== null;
}

/** Which of the writer's own keys a failed reply ran on; failures written before multi-provider BYOK were all Anthropic. */
export function replyByoProvider(metadata: JsonValue | null | undefined): AiProviderId {
  const recorded =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? metadata.byoProvider
      : undefined;
  return AI_PROVIDERS.find((provider) => provider === recorded) ?? "anthropic";
}
