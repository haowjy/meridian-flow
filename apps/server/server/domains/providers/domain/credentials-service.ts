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
import { OPENROUTER_BASE_URL } from "../../../shared/model-availability.js";
import type { SecretCipher } from "../../../shared/secret-cipher.js";
import type {
  ProviderCredentialsStore,
  StoredProviderCredential,
} from "../ports/credentials-store.js";
import { providerDisplayName } from "./provider-display.js";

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
  baseUrls?: Partial<Record<AiProviderId, string>>;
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

interface ProviderKeyCheckSpec {
  defaultBaseUrl: string;
  path: string;
  headers: (apiKey: string) => Record<string, string>;
  invalidStatuses: readonly number[];
  noApiAccessOn403?: boolean;
}

const PROVIDER_KEY_CHECK: Record<AiProviderId, ProviderKeyCheckSpec> = {
  anthropic: {
    defaultBaseUrl: "https://api.anthropic.com",
    path: "/v1/models?limit=1",
    headers: (apiKey) => ({
      "x-api-key": apiKey,
      "anthropic-version": ANTHROPIC_API_VERSION,
    }),
    invalidStatuses: [401],
    noApiAccessOn403: true,
  },
  openrouter: {
    defaultBaseUrl: OPENROUTER_BASE_URL,
    path: "/auth/key",
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    invalidStatuses: [401, 403],
  },
  openai: {
    defaultBaseUrl: "https://api.openai.com",
    path: "/v1/models",
    headers: (apiKey) => ({ Authorization: `Bearer ${apiKey}` }),
    invalidStatuses: [401],
    noApiAccessOn403: true,
  },
  google: {
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    path: "/v1beta/models?pageSize=1",
    headers: (apiKey) => ({ "x-goog-api-key": apiKey }),
    // Google returns 400 (API_KEY_INVALID) as well as 401/403 for bad keys.
    invalidStatuses: [400, 401, 403],
  },
};

export async function checkProviderApiKey(
  provider: AiProviderId,
  apiKey: string,
  options?: { baseUrl?: string; fetchImpl?: typeof fetch },
): Promise<ApiKeyCheckResult> {
  const spec = PROVIDER_KEY_CHECK[provider];
  const name = providerDisplayName(provider);
  const baseUrl = (options?.baseUrl ?? spec.defaultBaseUrl).replace(/\/+$/, "");
  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const response = await fetchFn(`${baseUrl}${spec.path}`, {
      method: "GET",
      headers: spec.headers(apiKey),
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    // Consume/cancel body so keep-alive sockets release cleanly without reading unused payload.
    await response.body?.cancel();
    if (response.status === 200) {
      return { status: "accepted", statusReason: null };
    }
    if (spec.noApiAccessOn403 && response.status === 403) {
      return {
        status: "invalid",
        statusReason: `This ${name} account or organization doesn't have API access.`,
      };
    }
    if (spec.invalidStatuses.includes(response.status)) {
      return { status: "invalid", statusReason: `${name} rejected this key.` };
    }
    return { status: "error", statusReason: `Couldn't reach ${name} to check this key.` };
  } catch {
    return { status: "error", statusReason: `Couldn't reach ${name} to check this key.` };
  }
}

export function createProviderCredentialsService(deps: ProviderCredentialsServiceDeps) {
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
            baseUrl: deps.baseUrls?.[provider],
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
        baseUrl: deps.baseUrls?.[provider],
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
