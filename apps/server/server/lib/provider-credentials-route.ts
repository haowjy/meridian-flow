import {
  type AiProviderId,
  aiProviderIdSchema,
  type PutProviderApiKeyRequest,
  type PutProviderRoutingRequest,
  putProviderApiKeySchema,
  putProviderRoutingSchema,
  type RestoreProviderApiKeyRequest,
  restoreProviderApiKeySchema,
} from "@meridian/contracts/providers";
import { createError } from "nitro/h3";
import { ProviderCredentialError } from "../domains/providers/index.js";

const STATUS: Record<ProviderCredentialError["code"], number> = {
  invalid_key: 400,
  credential_missing: 404,
  route_target_missing: 400,
};

export function parseProviderParam(raw: unknown): AiProviderId {
  const parsed = aiProviderIdSchema.safeParse(raw);
  if (!parsed.success) {
    throw createError({ statusCode: 404, message: "Unknown provider" });
  }
  return parsed.data;
}

export function parsePutApiKey(raw: unknown): PutProviderApiKeyRequest {
  const parsed = putProviderApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw createError({
      statusCode: 400,
      message: parsed.error.issues[0]?.message ?? "API key is required",
    });
  }
  return parsed.data;
}

export function parseRestoreApiKey(raw: unknown): RestoreProviderApiKeyRequest {
  const parsed = restoreProviderApiKeySchema.safeParse(raw);
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: "Undo token is required" });
  }
  return parsed.data;
}

export function parsePutRouting(raw: unknown): PutProviderRoutingRequest {
  const parsed = putProviderRoutingSchema.safeParse(raw);
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: "Invalid provider route" });
  }
  return parsed.data;
}

export async function providerOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof ProviderCredentialError) {
      throw createError({ statusCode: STATUS[error.code], message: error.message });
    }
    throw error;
  }
}
