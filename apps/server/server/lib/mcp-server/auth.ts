import { devAuthAppliesToRequest } from "@meridian/contracts/dev-auth";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { UserId } from "@meridian/contracts/runtime";
import { isTerminalTurnStatus, type Thread } from "@meridian/contracts/threads";
import {
  bearerAuthChallengeResponse,
  OAuthError,
  OAuthErrorCode,
} from "@modelcontextprotocol/server";
import { HTTPError } from "nitro/h3";
import type { ConnectedAppStore } from "../../domains/mcp/index.js";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../domains/observability/index.js";
import {
  type ProjectRepository,
  requireSpaceRole,
  type UserRepository,
} from "../../domains/projects/index.js";
import { requireThreadOwner } from "../../domains/threads/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import type { ResolvedExternalUser } from "../auth.js";
import {
  createWorkOsJwtVerifier,
  extractMcpClientName,
  type FlowMcpOAuthConfig,
  flowMcpResourceMetadataUrl,
  resolveDevMcpClient,
  resolveMcpClientLabel,
} from "./oauth.js";
import type { FlowMcpScope, FlowMcpTokens } from "./token.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface FlowMcpDevAuthConfig {
  /** Only true when DEV_AUTH_BYPASS=1 in local development; never enabled in production. */
  enabled: boolean;
  /** Optional static dev token (e.g. FLOW_DEV_MCP_TOKEN) mapped to `defaultExternalUserId`. */
  token?: string;
  defaultExternalUserId?: string;
}

export type Authorized =
  | { kind: "runner"; scope: FlowMcpScope; thread: Thread }
  | {
      kind: "connectedApp";
      userId: UserId;
      clientLabel: string;
      connectedAppId: ConnectedAppId;
      grantSid: string | null;
    };

export interface FlowMcpAuthorizerDeps {
  tokens: FlowMcpTokens;
  users: Pick<UserRepository, "findByExternalId">;
  provisionUser: (user: ResolvedExternalUser) => Promise<UserId>;
  resolveWorkOsUser: (externalUserId: string) => Promise<ResolvedExternalUser | null>;
  projects: ProjectRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "turns">;
  eventSink: EventSink;
  connectedApps: Pick<ConnectedAppStore, "verifyAndRecordAccess">;
  oauth: FlowMcpOAuthConfig | null;
  devAuth?: FlowMcpDevAuthConfig;
  checkRateLimit: (userId: string) => void;
}

function plainUnauthorizedResponse(): Response {
  return new Response("Unauthorized", {
    status: 401,
    headers: { "www-authenticate": 'Bearer realm="meridian-flow"' },
  });
}

function forbiddenJsonResponse(error: string): Response {
  return Response.json({ error }, { status: 403 });
}

export function createFlowMcpAuthorizer(deps: FlowMcpAuthorizerDeps) {
  const resourceMetadataUrl = deps.oauth ? flowMcpResourceMetadataUrl(deps.oauth) : undefined;
  const verifyWorkOsJwt = deps.oauth ? createWorkOsJwtVerifier(deps.oauth) : null;

  function oauthChallengeResponse(message: string): Response {
    if (!resourceMetadataUrl) return plainUnauthorizedResponse();
    return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InvalidToken, message), {
      resourceMetadataUrl,
    });
  }

  async function authorizeRunner(token: string): Promise<Authorized | Response> {
    const scope = deps.tokens.verify(token);
    if (!scope) return plainUnauthorizedResponse();
    try {
      await requireSpaceRole({ projects: deps.projects }, scope.projectId, scope.userId, "read");
      const thread = await requireThreadOwner(deps.threadRepos, scope.threadId, scope.userId);
      if (thread.projectId !== scope.projectId) {
        return forbiddenJsonResponse("This token is for another project");
      }
      const turn = await deps.threadRepos.turns.findById(scope.turnId);
      if (!turn || turn.threadId !== thread.id || isTerminalTurnStatus(turn.status)) {
        return plainUnauthorizedResponse();
      }
      return { kind: "runner", scope, thread };
    } catch (error) {
      if (error instanceof HTTPError && error.status === 403) {
        return forbiddenJsonResponse(error.message);
      }
      if (error instanceof HTTPError && error.status === 404) {
        return plainUnauthorizedResponse();
      }
      throw error;
    }
  }

  async function authorizeConnectedAppGates(
    userId: UserId,
    clientId: string,
    clientLabel: string | null,
    grantSid: string | null,
  ): Promise<Authorized | Response> {
    try {
      deps.checkRateLimit(userId);
    } catch (error) {
      if (error instanceof HTTPError && error.status === 429) {
        return Response.json(
          { error: "Too many requests" },
          { status: 429, headers: error.headers },
        );
      }
      throw error;
    }
    const access = await deps.connectedApps.verifyAndRecordAccess({
      userId,
      clientId,
      clientLabel,
      grantSid,
    });
    if (!access.allowed) {
      return oauthChallengeResponse(
        "Access was disconnected in Meridian Flow. Reconnect to grant access again.",
      );
    }
    return {
      kind: "connectedApp",
      userId,
      clientLabel: access.clientLabel,
      connectedAppId: access.id,
      grantSid,
    };
  }

  async function authorizeDevToken(
    token: string,
    request: Request,
  ): Promise<Authorized | Response | null> {
    if (!deps.devAuth?.enabled || !devAuthAppliesToRequest(request)) return null;
    let userId: UserId | null = null;
    if (deps.devAuth.token && token === deps.devAuth.token && deps.devAuth.defaultExternalUserId) {
      const user = await deps.users.findByExternalId(deps.devAuth.defaultExternalUserId);
      if (!user) return plainUnauthorizedResponse();
      userId = user.id;
    } else if (token.startsWith("dev:")) {
      const target = token.slice(4).trim();
      if (!target) return plainUnauthorizedResponse();
      const byExternal = await deps.users.findByExternalId(target);
      if (byExternal) {
        userId = byExternal.id;
      } else if (UUID_PATTERN.test(target)) {
        userId = target as UserId;
      } else {
        return plainUnauthorizedResponse();
      }
    } else {
      return null;
    }
    const devClient = resolveDevMcpClient(await extractMcpClientName(request));
    return authorizeConnectedAppGates(userId, devClient.clientId, devClient.clientLabel, null);
  }

  async function authorize(request: Request): Promise<Authorized | Response> {
    const header = request.headers.get("authorization");
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
      return oauthChallengeResponse("Authorization required");
    }
    if (token.startsWith("fmcp1.")) {
      return authorizeRunner(token);
    }
    const devResult = await authorizeDevToken(token, request);
    if (devResult) return devResult;

    if (!verifyWorkOsJwt) {
      return plainUnauthorizedResponse();
    }
    const verified = await verifyWorkOsJwt(token);
    if (!verified.ok) {
      return oauthChallengeResponse(verified.reason);
    }
    let userId: UserId;
    const existing = await deps.users.findByExternalId(verified.token.externalUserId);
    if (existing) {
      userId = existing.id;
    } else {
      let externalUser: ResolvedExternalUser | null;
      try {
        externalUser = await deps.resolveWorkOsUser(verified.token.externalUserId);
      } catch (error) {
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "mcp.auth",
          name: "workos_lookup.failed",
          payload: {
            externalUserId: verified.token.externalUserId,
            ...unknownToEventPayload(error),
          },
        });
        return Response.json(
          { error: "Unable to verify your account right now. Try again shortly." },
          { status: 503 },
        );
      }
      if (!externalUser) {
        return oauthChallengeResponse("Account not found. Sign in again.");
      }
      try {
        userId = await deps.provisionUser(externalUser);
      } catch (error) {
        if (error instanceof HTTPError && error.status === 409) {
          return Response.json(
            { error: error.message, code: "account_link_conflict" },
            { status: 409 },
          );
        }
        throw error;
      }
    }
    const requestClientName = await extractMcpClientName(request);
    const clientLabel = resolveMcpClientLabel(verified.token.clientId, requestClientName);
    return authorizeConnectedAppGates(
      userId,
      verified.token.clientId,
      clientLabel,
      verified.token.grantSid,
    );
  }

  return { authorize };
}
