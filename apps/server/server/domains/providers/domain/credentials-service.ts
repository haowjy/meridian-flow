import type { UserId } from "@meridian/contracts";
import {
  AI_PROVIDERS,
  type AiProviderId,
  MAX_PROVIDER_API_KEY_LENGTH,
  type ProviderAccountView,
  type ProviderApiKeyView,
  type ProviderCredentialId,
  type ProviderCredentialKind,
  type ProviderCredentialStatus,
  type ProviderRoute,
} from "@meridian/contracts/providers";
import type { DetachedWorkTracker } from "../../../shared/detached-work.js";
import type { SecretCipher } from "../../../shared/secret-cipher.js";
import type {
  ProviderCredentialsStore,
  StoredProviderCredential,
} from "../ports/credentials-store.js";
import { providerDisplayName } from "./byo-errors.js";

const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";
const DEFAULT_OPENAI_BASE_URL = "https://api.openai.com";
const DEFAULT_GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com";
const CHECK_TIMEOUT_MS = 5_000;
const ANTHROPIC_API_VERSION = "2023-06-01";
const KEY_HINT_PREFIXES = ["sk-ant-", "sk-or-", "sk-", "AIza"] as const;

export class ProviderCredentialError extends Error {
  constructor(
    readonly code: "invalid_key" | "credential_missing" | "route_target_missing",
    message: string,
  ) {
    super(message);
  }
}

export interface ApiKeyCheckResult {
  status: Extract<ProviderCredentialStatus, "accepted" | "invalid" | "error">;
  statusReason: string | null;
}

export type ActiveProviderRoute =
  | { route: "flow" }
  | {
      route: "api_key";
      credential: {
        id: ProviderCredentialId;
        version: number;
        status: ProviderCredentialStatus;
      };
    };

export interface ProviderCredentialsServiceDeps {
  store: ProviderCredentialsStore;
  cipher: SecretCipher;
  backgroundTasks?: DetachedWorkTracker;
  anthropicBaseUrl?: string;
  openrouterBaseUrl?: string;
  openaiBaseUrl?: string;
  googleBaseUrl?: string;
  fetchImpl?: typeof fetch;
  onApiKeyActivated?: (userId: UserId, provider: AiProviderId) => void;
}

export function formatKeyHint(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length < 12) return "••••";
  const last4 = trimmed.slice(-4);
  const prefix = KEY_HINT_PREFIXES.find((candidate) => trimmed.startsWith(candidate)) ?? "";
  return `${prefix}…${last4}`;
}

function credentialAad(
  userId: UserId,
  provider: AiProviderId,
  kind: ProviderCredentialKind,
): string {
  return `provider-credential:${userId}:${provider}:${kind}`;
}

function toApiKeyView(row: StoredProviderCredential): ProviderApiKeyView {
  return {
    id: row.id,
    keyHint: row.keyHint ?? "••••",
    status: row.status,
    statusReason: row.statusReason,
    checkedAt: row.checkedAt ? row.checkedAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function buildProviderView(
  provider: AiProviderId,
  route: ProviderRoute,
  credentials: readonly StoredProviderCredential[],
): ProviderAccountView {
  const apiKeyRow = credentials.find((c) => c.provider === provider && c.kind === "api_key");
  return {
    provider,
    route: apiKeyRow && route === "api_key" ? "api_key" : "flow",
    apiKey: apiKeyRow ? toApiKeyView(apiKeyRow) : null,
  };
}

export async function checkAnthropicApiKey(
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  const baseUrl = (options?.baseUrl ?? DEFAULT_ANTHROPIC_BASE_URL).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${baseUrl}/v1/models?limit=1`, {
      method: "GET",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    // Consume/cancel body so keep-alive sockets release cleanly without reading unused payload.
    await response.body?.cancel();
    if (response.status === 200) {
      return { status: "accepted", statusReason: null };
    }
    if (response.status === 401) {
      return { status: "invalid", statusReason: "Anthropic rejected this key." };
    }
    if (response.status === 403) {
      return {
        status: "invalid",
        statusReason: "This Anthropic account or organization doesn't have API access.",
      };
    }
    return { status: "error", statusReason: "Couldn't reach Anthropic to check this key." };
  } catch {
    return { status: "error", statusReason: "Couldn't reach Anthropic to check this key." };
  }
}

export async function checkOpenRouterApiKey(
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  const baseUrl = (options?.baseUrl ?? DEFAULT_OPENROUTER_BASE_URL).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${baseUrl}/auth/key`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 200) {
      return { status: "accepted", statusReason: null };
    }
    if (response.status === 401 || response.status === 403) {
      return { status: "invalid", statusReason: "OpenRouter rejected this key." };
    }
    return { status: "error", statusReason: "Couldn't reach OpenRouter to check this key." };
  } catch {
    return { status: "error", statusReason: "Couldn't reach OpenRouter to check this key." };
  }
}

export async function checkOpenAIApiKey(
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  const baseUrl = (options?.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 200) {
      return { status: "accepted", statusReason: null };
    }
    if (response.status === 401) {
      return { status: "invalid", statusReason: "OpenAI rejected this key." };
    }
    if (response.status === 403) {
      return {
        status: "invalid",
        statusReason: "This OpenAI account or organization doesn't have API access.",
      };
    }
    return { status: "error", statusReason: "Couldn't reach OpenAI to check this key." };
  } catch {
    return { status: "error", statusReason: "Couldn't reach OpenAI to check this key." };
  }
}

export async function checkGoogleApiKey(
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  const baseUrl = (options?.baseUrl ?? DEFAULT_GOOGLE_BASE_URL).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${baseUrl}/v1beta/models?pageSize=1`, {
      method: "GET",
      headers: {
        "x-goog-api-key": apiKey,
      },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (response.status === 200) {
      return { status: "accepted", statusReason: null };
    }
    // Google returns 400 (API_KEY_INVALID) as well as 401/403 for bad keys.
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      return { status: "invalid", statusReason: "Google Gemini rejected this key." };
    }
    return { status: "error", statusReason: "Couldn't reach Google Gemini to check this key." };
  } catch {
    return { status: "error", statusReason: "Couldn't reach Google Gemini to check this key." };
  }
}

export async function checkProviderApiKey(
  provider: AiProviderId,
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  switch (provider) {
    case "anthropic":
      return checkAnthropicApiKey(apiKey, options);
    case "openrouter":
      return checkOpenRouterApiKey(apiKey, options);
    case "openai":
      return checkOpenAIApiKey(apiKey, options);
    case "google":
      return checkGoogleApiKey(apiKey, options);
  }
}

export function createProviderCredentialsService(deps: ProviderCredentialsServiceDeps) {
  function baseUrlFor(provider: AiProviderId): string | undefined {
    switch (provider) {
      case "anthropic":
        return deps.anthropicBaseUrl;
      case "openrouter":
        return deps.openrouterBaseUrl;
      case "openai":
        return deps.openaiBaseUrl;
      case "google":
        return deps.googleBaseUrl;
    }
  }

  async function readProviderView(
    userId: UserId,
    provider: AiProviderId,
  ): Promise<ProviderAccountView> {
    const { credentials, routing } = await deps.store.findForProvider(userId, provider);
    return buildProviderView(provider, routing?.route ?? "flow", credentials);
  }

  return {
    async listProviders(userId: UserId): Promise<ProviderAccountView[]> {
      const { credentials, routings } = await deps.store.listForUser(userId);
      const routingByProvider = new Map(routings.map((row) => [row.provider, row.route]));
      return AI_PROVIDERS.map((provider) =>
        buildProviderView(provider, routingByProvider.get(provider) ?? "flow", credentials),
      );
    },

    async saveApiKey(
      userId: UserId,
      provider: AiProviderId,
      rawApiKey: string,
    ): Promise<ProviderAccountView> {
      const trimmed = rawApiKey.trim();
      if (!trimmed) {
        throw new ProviderCredentialError("invalid_key", "API key is required.");
      }
      if (trimmed.length > MAX_PROVIDER_API_KEY_LENGTH) {
        throw new ProviderCredentialError("invalid_key", "API key is too long.");
      }
      const ciphertext = deps.cipher.seal(trimmed, credentialAad(userId, provider, "api_key"));
      const keyHint = formatKeyHint(trimmed);
      const saved = await deps.store.saveApiKeyAtomic({
        userId,
        provider,
        ciphertext,
        keyHint,
      });
      if (saved.route === "api_key") {
        deps.onApiKeyActivated?.(userId, provider);
      }

      const runBackgroundCheck = async () => {
        try {
          const check = await checkProviderApiKey(provider, trimmed, {
            baseUrl: baseUrlFor(provider),
            fetchImpl: deps.fetchImpl,
          });
          await deps.store.updateStatusIfVersion({
            userId,
            credentialId: saved.credential.id,
            version: saved.credential.version,
            status: check.status,
            statusReason: check.statusReason,
            checkedAt: new Date(),
          });
        } catch {
          // Best-effort background check; writer can retry via Check.
        }
      };
      if (deps.backgroundTasks) {
        deps.backgroundTasks.track(runBackgroundCheck(), "provider api-key check");
      } else {
        void runBackgroundCheck();
      }

      return buildProviderView(provider, saved.route, [saved.credential]);
    },

    async checkApiKey(userId: UserId, provider: AiProviderId): Promise<ProviderAccountView> {
      const { credentials } = await deps.store.findForProvider(userId, provider);
      const row = credentials.find((c) => c.kind === "api_key");
      if (!row?.ciphertext) {
        throw new ProviderCredentialError("credential_missing", "No API key is saved.");
      }
      const apiKey = deps.cipher
        .open(row.ciphertext, credentialAad(userId, provider, "api_key"))
        .trim();
      const check = await checkProviderApiKey(provider, apiKey, {
        baseUrl: baseUrlFor(provider),
        fetchImpl: deps.fetchImpl,
      });
      // Key-check endpoints cannot see account balance; keep out-of-credit status until a model call succeeds or the key is replaced.
      const keepOutOfCredit = row.status === "out_of_credit" && check.status !== "invalid";
      if (!keepOutOfCredit) {
        await deps.store.updateStatusIfVersion({
          userId,
          credentialId: row.id,
          version: row.version,
          status: check.status,
          statusReason: check.statusReason,
          checkedAt: new Date(),
        });
      }
      return readProviderView(userId, provider);
    },

    async removeApiKey(userId: UserId, provider: AiProviderId): Promise<ProviderAccountView> {
      await deps.store.deleteApiKeyAtomic(userId, provider);
      return readProviderView(userId, provider);
    },

    async setRouting(
      userId: UserId,
      provider: AiProviderId,
      route: ProviderRoute,
    ): Promise<ProviderAccountView> {
      const result = await deps.store.setRoutingAtomic(userId, provider, route);
      if (!result.ok) {
        throw new ProviderCredentialError(
          "route_target_missing",
          `Save a ${providerDisplayName(provider)} API key before switching to it.`,
        );
      }
      const view = await readProviderView(userId, provider);
      if (view.route === "api_key") {
        deps.onApiKeyActivated?.(userId, provider);
      }
      return view;
    },

    async readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute> {
      const apiKeyRow = await deps.store.findActiveApiKey(userId, provider);
      if (!apiKeyRow) return { route: "flow" };
      return {
        route: "api_key",
        credential: {
          id: apiKeyRow.id,
          version: apiKeyRow.version,
          status: apiKeyRow.status,
        },
      };
    },

    async decryptApiKey(
      userId: UserId,
      provider: AiProviderId,
      credentialId: ProviderCredentialId,
    ): Promise<{ apiKey: string; version: number; status: ProviderCredentialStatus } | null> {
      const row = await deps.store.findCredentialById(userId, provider, "api_key", credentialId);
      if (!row?.ciphertext) return null;
      const decrypted = deps.cipher
        .open(row.ciphertext, credentialAad(userId, provider, "api_key"))
        .trim();
      return decrypted.length > 0
        ? { apiKey: decrypted, version: row.version, status: row.status }
        : null;
    },

    async markStatusIfVersion(
      userId: UserId,
      credentialId: ProviderCredentialId,
      credentialVersion: number,
      status: ProviderCredentialStatus,
      statusReason: string | null,
    ): Promise<boolean> {
      return deps.store.updateStatusIfVersion({
        userId,
        credentialId,
        version: credentialVersion,
        status,
        statusReason,
        checkedAt: new Date(),
      });
    },
  };
}

export type ProviderCredentialsService = ReturnType<typeof createProviderCredentialsService>;
