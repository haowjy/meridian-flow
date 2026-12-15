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
  clientLabel: string;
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

export function deriveMcpClientLabel(clientId: unknown): string {
  if (typeof clientId === "string") {
    if (clientId.startsWith("https://claude.ai/")) return "Claude Code";
    if (clientId.startsWith("https://chatgpt.com/")) return "Codex";
  }
  return "Local";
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
          clientLabel: deriveMcpClientLabel(payload.client_id),
          grantSid,
        },
      };
    } catch {
      return { ok: false, reason: "Invalid or expired access token" };
    }
  };
}
