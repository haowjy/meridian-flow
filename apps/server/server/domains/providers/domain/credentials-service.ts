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

const DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com";
const CHECK_TIMEOUT_MS = 5_000;
const ANTHROPIC_API_VERSION = "2023-06-01";
const DEFAULT_UNDO_WINDOW_MS = 12_000;

interface PendingRemovedApiKey {
  userId: UserId;
  provider: AiProviderId;
  ciphertext: string;
  keyHint: string;
  status: ProviderCredentialStatus;
  statusReason: string | null;
  checkedAt: Date | null;
  previousRoute: ProviderRoute;
  expiresAt: number;
  timer: ReturnType<typeof setTimeout>;
}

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
      } | null;
    };

export interface ProviderCredentialsServiceDeps {
  store: ProviderCredentialsStore;
  cipher: SecretCipher;
  backgroundTasks?: DetachedWorkTracker;
  anthropicBaseUrl?: string;
  fetchImpl?: typeof fetch;
  onApiKeyActivated?: (userId: UserId, provider: AiProviderId) => void;
  undoWindowMs?: number;
}

export function formatKeyHint(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.length < 12) return "••••";
  const last4 = trimmed.slice(-4);
  const prefix = trimmed.startsWith("sk-ant-") ? "sk-ant-" : "";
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
    route,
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

export function createProviderCredentialsService(deps: ProviderCredentialsServiceDeps) {
  const undoWindowMs = deps.undoWindowMs ?? DEFAULT_UNDO_WINDOW_MS;
  const pendingRemoved = new Map<string, PendingRemovedApiKey>();

  function clearPendingUndoFor(userId: UserId, provider: AiProviderId) {
    for (const [token, entry] of pendingRemoved) {
      if (entry.userId === userId && entry.provider === provider) {
        clearTimeout(entry.timer);
        pendingRemoved.delete(token);
      }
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
      clearPendingUndoFor(userId, provider);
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
          const check = await checkAnthropicApiKey(trimmed, {
            baseUrl: deps.anthropicBaseUrl,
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
      const check = await checkAnthropicApiKey(apiKey, {
        baseUrl: deps.anthropicBaseUrl,
        fetchImpl: deps.fetchImpl,
      });
      await deps.store.updateStatusIfVersion({
        userId,
        credentialId: row.id,
        version: row.version,
        status: check.status,
        statusReason: check.statusReason,
        checkedAt: new Date(),
      });
      return readProviderView(userId, provider);
    },

    async removeApiKey(
      userId: UserId,
      provider: AiProviderId,
    ): Promise<{ provider: ProviderAccountView; undoToken: string | null }> {
      clearPendingUndoFor(userId, provider);
      const { removed } = await deps.store.deleteApiKeyAtomic(userId, provider);
      let undoToken: string | null = null;
      if (removed?.credential.ciphertext) {
        const token = crypto.randomUUID();
        const timer = setTimeout(() => {
          pendingRemoved.delete(token);
        }, undoWindowMs);
        timer.unref?.();
        pendingRemoved.set(token, {
          userId,
          provider,
          ciphertext: removed.credential.ciphertext,
          keyHint: removed.credential.keyHint ?? "••••",
          status: removed.credential.status,
          statusReason: removed.credential.statusReason,
          checkedAt: removed.credential.checkedAt,
          previousRoute: removed.previousRoute,
          expiresAt: Date.now() + undoWindowMs,
          timer,
        });
        undoToken = token;
      }
      return { provider: await readProviderView(userId, provider), undoToken };
    },

    async restoreApiKey(
      userId: UserId,
      provider: AiProviderId,
      undoToken: string,
    ): Promise<ProviderAccountView> {
      const entry = pendingRemoved.get(undoToken);
      if (
        !entry ||
        entry.userId !== userId ||
        entry.provider !== provider ||
        Date.now() > entry.expiresAt
      ) {
        if (entry && Date.now() > entry.expiresAt) {
          clearTimeout(entry.timer);
          pendingRemoved.delete(undoToken);
        }
        throw new ProviderCredentialError(
          "credential_missing",
          "Undo window expired; add the API key again.",
        );
      }
      clearTimeout(entry.timer);
      pendingRemoved.delete(undoToken);
      const restored = await deps.store.restoreApiKeyAtomic({
        userId,
        provider,
        ciphertext: entry.ciphertext,
        keyHint: entry.keyHint,
        status: entry.status,
        statusReason: entry.statusReason,
        checkedAt: entry.checkedAt,
        route: entry.previousRoute,
      });
      if (!restored.ok) {
        return readProviderView(userId, provider);
      }
      if (restored.route === "api_key") {
        deps.onApiKeyActivated?.(userId, provider);
      }
      return buildProviderView(provider, restored.route, [restored.credential]);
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
          "Save an Anthropic API key before switching Claude models to it.",
        );
      }
      if (route === "api_key") {
        deps.onApiKeyActivated?.(userId, provider);
      }
      return readProviderView(userId, provider);
    },

    async readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute> {
      const { credentials, routing } = await deps.store.findForProvider(userId, provider);
      const route = routing?.route ?? "flow";
      if (route === "flow") return { route: "flow" };
      const apiKeyRow = credentials.find((c) => c.kind === "api_key");
      return {
        route: "api_key",
        credential: apiKeyRow
          ? { id: apiKeyRow.id, version: apiKeyRow.version, status: apiKeyRow.status }
          : null,
      };
    },

    async decryptApiKey(
      userId: UserId,
      provider: AiProviderId,
      credentialId: ProviderCredentialId,
    ): Promise<{ apiKey: string; version: number } | null> {
      const row = await deps.store.findCredentialById(userId, provider, "api_key", credentialId);
      if (!row?.ciphertext) return null;
      const decrypted = deps.cipher
        .open(row.ciphertext, credentialAad(userId, provider, "api_key"))
        .trim();
      return decrypted.length > 0 ? { apiKey: decrypted, version: row.version } : null;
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
