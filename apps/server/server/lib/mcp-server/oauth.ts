import {
  buildOAuthProtectedResourceMetadata,
  getOAuthProtectedResourceMetadataUrl,
  type OAuthProtectedResourceMetadata,
} from "@modelcontextprotocol/server";
import { createRemoteJWKSet, jwtVerify } from "jose";

export interface FlowMcpOAuthConfig {
  /** Public canonical URL of the MCP endpoint, e.g. `https://app.meridianflow.com/mcp`. */
  resourceUrl: URL;
  /** WorkOS AuthKit issuer origin, e.g. `https://auth.meridianflow.com`. */
  issuerUrl: string;
  /** Optional JWKS override (defaults to `${issuerUrl}/oauth2/jwks`). */
  jwksUrl?: string;
  /** Local testing only — allows non-HTTPS issuer URLs. */
  dangerouslyAllowInsecureIssuerUrl?: boolean;
}

export interface VerifiedWorkOsToken {
  externalUserId: string;
  clientId: string;
  clientLabel: string | null;
  grantSid: string | null;
}

export function normalizeOrigin(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveFlowMcpOAuthConfig(env: {
  MERIDIAN_APP_ORIGIN?: string;
  WORKOS_REDIRECT_URI?: string;
  WORKOS_AUTHKIT_DOMAIN?: string;
}): FlowMcpOAuthConfig | null {
  const rawDomain = env.WORKOS_AUTHKIT_DOMAIN?.trim();
  if (!rawDomain) return null;
  const appOrigin =
    normalizeOrigin(env.MERIDIAN_APP_ORIGIN) ?? normalizeOrigin(env.WORKOS_REDIRECT_URI);
  if (!appOrigin) return null;
  const issuerCandidate = /^https?:\/\//i.test(rawDomain) ? rawDomain : `https://${rawDomain}`;
  const issuerUrl = normalizeOrigin(issuerCandidate);
  if (!issuerUrl) return null;
  return {
    resourceUrl: new URL("/mcp", appOrigin),
    issuerUrl,
  };
}

const MAX_CLIENT_LABEL_LENGTH = 64;
const MAX_DEV_CLIENT_SLUG_LENGTH = 48;
const MAX_INITIALIZE_INSPECT_BYTES = 64 * 1024;

const KNOWN_MCP_CLIENT_NAMES: Readonly<Record<string, string>> = {
  "claude-code": "Claude Code",
  "claude code": "Claude Code",
  codex: "Codex",
  "codex-cli": "Codex",
  "codex-mcp-client": "Codex",
  "openai-codex": "Codex",
  chatgpt: "ChatGPT",
  agy: "Antigravity",
  antigravity: "Antigravity",
  "antigravity-cli": "Antigravity",
  gemini: "Gemini CLI",
  "gemini-cli": "Gemini CLI",
  "claude-ai": "Claude",
  "claude-desktop": "Claude",
  claude: "Claude",
  grok: "Grok Build",
  "grok-build": "Grok Build",
  "grok build": "Grok Build",
  cursor: "Grok Build",
  "cursor-vscode": "Grok Build",
  opencode: "OpenCode",
  windsurf: "Windsurf",
  vscode: "VS Code",
  "visual studio code": "VS Code",
};

/**
 * Resolves a human-facing app label from MCP `initialize` `clientInfo.name` and/or OAuth
 * `client_id`. Returns `null` when neither identifies a specific client so callers do not
 * overwrite a persisted label with the `"Local"` fallback on later non-`initialize` calls.
 */
export function resolveMcpClientLabel(
  clientId: unknown,
  clientInfoName?: string | null,
): string | null {
  if (typeof clientInfoName === "string") {
    const trimmed = clientInfoName.trim();
    if (trimmed.length > 0) {
      const normalized = trimmed.toLowerCase().replace(/\s+/g, " ");
      return KNOWN_MCP_CLIENT_NAMES[normalized] ?? trimmed.slice(0, MAX_CLIENT_LABEL_LENGTH);
    }
  }
  if (typeof clientId === "string") {
    if (clientId.startsWith("https://claude.ai/oauth/claude-code")) return "Claude Code";
    if (clientId.startsWith("https://claude.ai/")) return "Claude";
    if (clientId.startsWith("https://chatgpt.com/oauth/codex")) return "Codex";
    if (clientId.startsWith("https://chatgpt.com/")) return "ChatGPT";
  }
  return null;
}

export function resolveDevMcpClient(clientInfoName?: string | null): {
  clientId: string;
  clientLabel: string | null;
} {
  const clientLabel = resolveMcpClientLabel(undefined, clientInfoName);
  if (!clientLabel) {
    return { clientId: "dev:local", clientLabel: null };
  }
  const slug = clientLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_DEV_CLIENT_SLUG_LENGTH);
  return {
    clientId: slug ? `dev:${slug}` : "dev:local",
    clientLabel,
  };
}

// 2025 clients name themselves only on `initialize`; 2026-07-28 clients carry clientInfo in every
// request's `_meta` and never send `initialize`.
function extractClientNameFromPayload(payload: unknown): string | null {
  const items = Array.isArray(payload) ? payload : [payload];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const params = (item as Record<string, unknown>).params;
    if (!params || typeof params !== "object") continue;
    const record = params as Record<string, unknown>;
    const meta = record._meta as Record<string, unknown> | undefined;
    const clientInfo =
      (item as Record<string, unknown>).method === "initialize"
        ? record.clientInfo
        : meta?.["io.modelcontextprotocol/clientInfo"];
    if (!clientInfo || typeof clientInfo !== "object") continue;
    const name = (clientInfo as Record<string, unknown>).name;
    if (typeof name === "string") {
      const trimmed = name.trim();
      if (trimmed.length > 0) return trimmed;
    }
  }
  return null;
}

export async function extractMcpClientName(request: Request): Promise<string | null> {
  if (request.method !== "POST") return null;
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) return null;
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_INITIALIZE_INSPECT_BYTES) {
    return null;
  }
  try {
    const payload: unknown = await request.clone().json();
    return extractClientNameFromPayload(payload);
  } catch {
    return null;
  }
}

export function buildFlowMcpProtectedResourceMetadata(
  config: FlowMcpOAuthConfig,
): OAuthProtectedResourceMetadata & { bearer_methods_supported: string[] } {
  const metadata = buildOAuthProtectedResourceMetadata({
    oauthMetadata: {
      issuer: config.issuerUrl,
      authorization_endpoint: `${config.issuerUrl}/oauth2/authorize`,
      token_endpoint: `${config.issuerUrl}/oauth2/token`,
      response_types_supported: ["code"],
    },
    resourceServerUrl: config.resourceUrl,
    resourceName: "Meridian Flow",
    dangerouslyAllowInsecureIssuerUrl: config.dangerouslyAllowInsecureIssuerUrl,
  });
  return {
    ...metadata,
    bearer_methods_supported: ["header"],
  };
}

export function flowMcpResourceMetadataUrl(config: FlowMcpOAuthConfig): string {
  return getOAuthProtectedResourceMetadataUrl(config.resourceUrl);
}

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, OPTIONS",
  "access-control-allow-headers": "authorization, content-type, mcp-protocol-version",
};

export function protectedResourceMetadataHttpResponse(
  request: Request,
  config: FlowMcpOAuthConfig | null,
): Response {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (request.method !== "GET") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { ...CORS_HEADERS, allow: "GET, OPTIONS" },
    });
  }
  if (!config) {
    return Response.json(
      { error: "OAuth Protected Resource Metadata is not configured." },
      { status: 404, headers: CORS_HEADERS },
    );
  }
  return Response.json(buildFlowMcpProtectedResourceMetadata(config), {
    status: 200,
    headers: { ...CORS_HEADERS, "cache-control": "public, max-age=300" },
  });
}

export function createWorkOsJwtVerifier(config: FlowMcpOAuthConfig) {
  const jwks = createRemoteJWKSet(new URL(config.jwksUrl ?? `${config.issuerUrl}/oauth2/jwks`));
  const audience = config.resourceUrl.href;

  return async function verifyWorkOsJwt(
    token: string,
  ): Promise<{ ok: true; token: VerifiedWorkOsToken } | { ok: false; reason: string }> {
    try {
      const { payload } = await jwtVerify(token, jwks, {
        issuer: config.issuerUrl,
        audience,
      });
      if (payload.sub_profile === "ai_agent") {
        return { ok: false, reason: "Agent tokens are not permitted" };
      }
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        return { ok: false, reason: "Token missing subject claim" };
      }
      const clientId =
        typeof payload.client_id === "string" && payload.client_id.trim().length > 0
          ? payload.client_id.trim()
          : "oauth:unknown";
      const grantSid =
        typeof payload.sid === "string" && payload.sid.length > 0 ? payload.sid : null;
      return {
        ok: true,
        token: {
          externalUserId: payload.sub,
          clientId,
          clientLabel: resolveMcpClientLabel(payload.client_id),
          grantSid,
        },
      };
    } catch {
      return { ok: false, reason: "Invalid or expired access token" };
    }
  };
}
