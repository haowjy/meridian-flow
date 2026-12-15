import { randomUUID } from "node:crypto";
import { devAuthAppliesToRequest } from "@meridian/contracts/dev-auth";
import type { ProjectId, TurnId, UserId } from "@meridian/contracts/runtime";
import {
  isTerminalTurnStatus,
  mediaRefAddress,
  NO_OVERRIDES,
  type Thread,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import { inlineMediaBytes } from "@meridian-flow/runtime/gateway";
import {
  bearerAuthChallengeResponse,
  type CallToolResult,
  createMcpHandler,
  type ListToolsResult,
  OAuthError,
  OAuthErrorCode,
  Server,
} from "@modelcontextprotocol/server";
import { HTTPError } from "nitro/h3";
import type { ConnectedAppStore } from "../../domains/mcp/index.js";
import type { EventSink } from "../../domains/observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import {
  type ProjectRepository,
  requireSpaceRole,
  type UserRepository,
  type WorkRepository,
} from "../../domains/projects/index.js";
import {
  CORE_TOOL_NAMES,
  describeMedia,
  type ExternalTurnDelivery,
  INLINE_MEDIA_BYTES,
  type LinkWindow,
  MediaResolutionError,
  type MediaResolverPort,
  type ResolvedMedia,
  resolveAgentThreadTurnContext,
  type ToolExecutor,
  type ToolRegistry,
} from "../../domains/runtime/index.js";
import { requireThreadOwner } from "../../domains/threads/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import { limitUser } from "../rate-limit.js";
import { createThreadForProject } from "../thread-creation.js";
import {
  createWorkOsJwtVerifier,
  DEFAULT_MCP_CLIENT_LABEL,
  extractMcpInitializeClientName,
  type FlowMcpOAuthConfig,
  flowMcpResourceMetadataUrl,
  protectedResourceMetadataHttpResponse,
  resolveDevMcpClient,
  resolveMcpClientLabel,
} from "./oauth.js";
import type { FlowMcpScope, FlowMcpTokens } from "./token.js";

export type { FlowMcpOAuthConfig } from "./oauth.js";
export { resolveFlowMcpOAuthConfig } from "./oauth.js";
export { flowMcpResponseId };

// ask_user would suspend the run mid-CLI-process, which an external CLI can't resume.
const MCP_TOOL_NAMES: ReadonlySet<string> = new Set(
  CORE_TOOL_NAMES.filter((name) => name !== "ask_user"),
);

const ALWAYS_READ_ONLY_TOOLS: ReadonlySet<string> = new Set(["read", "ls", "grep"]);
const READ_ONLY_WORK_COMMANDS: ReadonlySet<string> = new Set(["list", "show"]);
const READ_ONLY_COMMENT_ACTIONS: ReadonlySet<string> = new Set(["list", "read"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const BYTES_ONLY_WINDOW: LinkWindow = { startMs: 0, lengthSeconds: 0 };

type McpContentBlock = CallToolResult["content"][number];

const SPACE_TOOL_DEFINITION: ListToolsResult["tools"][number] = {
  name: "space",
  description:
    "List your Meridian Flow Spaces. Pass a Space ID or exact name in the `space` argument of other tools (optional if you only have one Space).",
  inputSchema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        enum: ["list"],
        description: 'Command to run ("list").',
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: true,
  },
};

function isReadOnlyToolCall(name: string, args: Record<string, unknown>): boolean {
  if (ALWAYS_READ_ONLY_TOOLS.has(name)) return true;
  if (name === "work" && typeof args.command === "string") {
    return READ_ONLY_WORK_COMMANDS.has(args.command);
  }
  if (name === "comment" && typeof args.action === "string") {
    return READ_ONLY_COMMENT_ACTIONS.has(args.action);
  }
  return false;
}

function withSpaceArgument(
  schema: Record<string, unknown>,
): ListToolsResult["tools"][number]["inputSchema"] {
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? { ...(schema.properties as Record<string, unknown>) }
      : {};
  properties.space = {
    type: "string",
    description: "Space ID or exact name; optional if you only have one Space.",
  };
  return {
    ...schema,
    properties,
  } as ListToolsResult["tools"][number]["inputSchema"];
}

function selectInlineVariant(
  resolved: ResolvedMedia,
): { variant: "preview" | "original"; mimeType: string } | null {
  const fits = (sizeBytes: number) =>
    Number.isFinite(sizeBytes) &&
    sizeBytes >= 0 &&
    inlineMediaBytes(sizeBytes) <= INLINE_MEDIA_BYTES;
  if (resolved.preview && fits(resolved.preview.sizeBytes)) {
    return { variant: "preview", mimeType: resolved.preview.mediaType };
  }
  if (fits(resolved.sizeBytes)) {
    return { variant: "original", mimeType: resolved.mediaType };
  }
  return null;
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

export interface FlowMcpDevAuthConfig {
  /** Only true when DEV_AUTH_BYPASS=1 in local development; never enabled in production. */
  enabled: boolean;
  /** Optional static dev token (e.g. FLOW_DEV_MCP_TOKEN) mapped to `defaultExternalUserId`. */
  token?: string;
  defaultExternalUserId?: string;
}

export interface FlowMcpServerDeps {
  tokens: FlowMcpTokens;
  users: Pick<UserRepository, "findByExternalId">;
  projects: ProjectRepository;
  workRepo: WorkRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "turns" | "threadWorks" | "transaction">;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  toolRegistry: ToolRegistry;
  toolExecutor: ToolExecutor;
  mediaResolver: MediaResolverPort;
  delivery: ExternalTurnDelivery;
  eventSink: EventSink;
  isSubscribed(userId: string): Promise<boolean>;
  connectedApps?: Pick<ConnectedAppStore, "verifyAndRecordAccess">;
  oauth?: FlowMcpOAuthConfig | null;
  devAuth?: FlowMcpDevAuthConfig;
  /** Optional rate-limit override (defaults to `limitUser("mcp", userId)`). */
  checkRateLimit?: (userId: string) => void;
}

type Authorized =
  | { kind: "hosted"; scope: FlowMcpScope; thread: Thread }
  | { kind: "account"; userId: UserId; clientLabel: string };

export interface FlowMcpServer {
  tokens: FlowMcpTokens;
  /** Serves one Streamable HTTP request to `/mcp`. */
  fetch(request: Request): Promise<Response>;
  /** Serves RFC 9728 OAuth Protected Resource Metadata at `/.well-known/oauth-protected-resource[/mcp]`. */
  protectedResourceMetadataResponse(request: Request): Response;
  close(): Promise<void>;
}

export function createFlowMcpServer(deps: FlowMcpServerDeps): FlowMcpServer {
  const oauth = deps.oauth ?? null;
  const resourceMetadataUrl = oauth ? flowMcpResourceMetadataUrl(oauth) : undefined;
  const verifyWorkOsJwt = oauth ? createWorkOsJwtVerifier(oauth) : null;
  const checkRateLimit = deps.checkRateLimit ?? ((userId: string) => limitUser("mcp", userId));
  const pendingChangeLogs = new Map<string, Promise<Thread>>();

  function oauthChallengeResponse(message: string): Response {
    if (!resourceMetadataUrl) return plainUnauthorizedResponse();
    return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InvalidToken, message), {
      resourceMetadataUrl,
    });
  }

  async function exposedTools(thread: Thread) {
    const agent = await resolveAgentThreadTurnContext({
      thread,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      threads: deps.threadRepos.threads,
      toolRegistry: deps.toolRegistry,
      baseTools: deps.toolRegistry.getDefinitions(),
    });
    const tools = [...agent.tools, ...agent.deferredTools].filter(({ name }) =>
      MCP_TOOL_NAMES.has(name),
    );
    return { agentSlug: agent.agentSlug, tools: new Map(tools.map((tool) => [tool.name, tool])) };
  }

  async function toMcpContentBlock(
    part: ToolContentPart,
    target: { projectId: ProjectId; threadId: string; userId: UserId },
  ): Promise<McpContentBlock> {
    if (part.type !== "media") return { type: "text", text: part.text };
    const unavailable = (reason: string): McpContentBlock => ({
      type: "text",
      text: describeMedia(part, reason),
    });
    try {
      const resolved = await deps.mediaResolver.resolve(
        { projectId: target.projectId, threadId: target.threadId, actorUserId: target.userId },
        part,
        BYTES_ONLY_WINDOW,
      );
      if (!resolved) return unavailable("No longer available.");
      const chosen = selectInlineVariant(resolved);
      if (!chosen) return unavailable("Exceeds the inline MCP size limit.");
      const source = await resolved.source(chosen.variant, "bytes");
      if (!source || !("data" in source)) return unavailable("No longer available.");
      const mimeLower = chosen.mimeType.toLowerCase();
      if (mimeLower.startsWith("image/")) {
        return { type: "image", data: source.data, mimeType: chosen.mimeType };
      }
      if (mimeLower.startsWith("audio/")) {
        return { type: "audio", data: source.data, mimeType: chosen.mimeType };
      }
      return {
        type: "resource",
        resource: {
          uri: mediaRefAddress(part.ref),
          mimeType: chosen.mimeType,
          blob: source.data,
        },
      };
    } catch (error) {
      if (error instanceof MediaResolutionError) {
        return unavailable("Could not read media from storage.");
      }
      throw error;
    }
  }

  async function listAccessibleSpaces(userId: UserId) {
    const all = await deps.projects.listByUser(userId);
    const nonPersonal = all.filter((project) => !project.isPersonal);
    const visible = nonPersonal.length > 0 ? nonPersonal : all;
    return { all, visible };
  }

  function formatSpacesList(
    spaces: ReadonlyArray<{ id: string; name: string; role: string }>,
  ): string {
    return spaces
      .map((space) => `- ${space.name} (id: ${space.id}, role: ${space.role})`)
      .join("\n");
  }

  async function resolveSpaceForAccount(
    userId: UserId,
    spaceArg: string | undefined,
  ): Promise<
    | { ok: true; project: { id: ProjectId; name: string; role: string } }
    | { ok: false; message: string }
  > {
    const { all, visible } = await listAccessibleSpaces(userId);
    if (spaceArg) {
      const byId = all.find((project) => project.id === spaceArg);
      if (byId)
        return {
          ok: true,
          project: { id: byId.id as ProjectId, name: byId.name, role: byId.role },
        };
      const exactNameMatches = all.filter((project) => project.name === spaceArg);
      if (exactNameMatches.length === 1 && exactNameMatches[0]) {
        const match = exactNameMatches[0];
        return {
          ok: true,
          project: { id: match.id as ProjectId, name: match.name, role: match.role },
        };
      }
      if (exactNameMatches.length > 1) {
        return {
          ok: false,
          message: `Multiple Spaces are named "${spaceArg}". Pass the Space ID instead:\n${formatSpacesList(exactNameMatches)}`,
        };
      }
      if (visible.length === 0) {
        return {
          ok: false,
          message: `Space "${spaceArg}" not found. You do not have any Spaces yet.`,
        };
      }
      return {
        ok: false,
        message: `Space "${spaceArg}" not found. Available Spaces:\n${formatSpacesList(visible)}\nPass the Space ID or exact name in the \`space\` argument.`,
      };
    }

    if (visible.length === 1 && visible[0]) {
      const only = visible[0];
      return {
        ok: true,
        project: { id: only.id as ProjectId, name: only.name, role: only.role },
      };
    }
    if (visible.length === 0) {
      return { ok: false, message: "You do not have any Meridian Flow Spaces yet." };
    }
    return {
      ok: false,
      message: `Multiple Spaces are available. Pass the \`space\` argument with a Space ID or exact name:\n${formatSpacesList(visible)}`,
    };
  }

  async function resolveOrCreateChangeLogThread(
    userId: UserId,
    projectId: ProjectId,
    clientLabel: string,
  ): Promise<Thread> {
    const existing = await deps.threadRepos.threads.findLiveMcpChangeLog(userId, projectId);
    if (existing) return existing;

    const key = `${userId}:${projectId}`;
    const inFlight = pendingChangeLogs.get(key);
    if (inFlight) return inFlight;

    const createPromise = (async () => {
      const rechecked = await deps.threadRepos.threads.findLiveMcpChangeLog(userId, projectId);
      if (rechecked) return rechecked;
      const catalog = await deps.agentCatalog.list(userId, { projectId });
      const defaultAgent =
        catalog.agents.find((agent) => agent.slug === "general" && agent.selection) ??
        catalog.agents.find((agent) => agent.selection);
      if (!defaultAgent?.selection) {
        throw new Error("No primary agent available for MCP change log");
      }
      return createThreadForProject(
        {
          projects: deps.projects,
          workRepo: deps.workRepo,
          threads: deps.threadRepos.threads,
          threadWorks: deps.threadRepos.threadWorks,
          transaction: deps.threadRepos.transaction,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
          eventSink: deps.eventSink,
        },
        {
          projectId,
          userId,
          title: clientLabel === "Local" ? "Local edits" : clientLabel,
          agentSelection: defaultAgent.selection,
          overrides: NO_OVERRIDES,
          metadata: { mcpChangeLog: { clientLabel } },
        },
      );
    })();

    pendingChangeLogs.set(key, createPromise);
    try {
      return await createPromise;
    } finally {
      if (pendingChangeLogs.get(key) === createPromise) {
        pendingChangeLogs.delete(key);
      }
    }
  }

  function formatToolResultMeta(result: {
    result?: unknown;
    metadata?: unknown;
    blockId?: string;
  }): Record<string, unknown> {
    const toolResultMeta: Record<string, unknown> = {};
    if (result.result !== undefined) toolResultMeta.result = result.result;
    if (result.metadata !== undefined) toolResultMeta.metadata = result.metadata;
    if (result.blockId !== undefined) toolResultMeta.blockId = result.blockId;
    return toolResultMeta;
  }

  function serverForHosted({ scope, thread }: Extract<Authorized, { kind: "hosted" }>): Server {
    const server = new Server(
      { name: "meridian-flow", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
      const { tools } = await exposedTools(thread);
      return {
        tools: [...tools.values()].map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema: inputSchema as ListToolsResult["tools"][number]["inputSchema"],
          ...(ALWAYS_READ_ONLY_TOOLS.has(name) ? { annotations: { readOnlyHint: true } } : {}),
        })),
      };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: args = {} } = request.params;
      const { agentSlug, tools } = await exposedTools(thread);
      if (!tools.has(name))
        return { content: [{ type: "text", text: `Tool not found: ${name}.` }], isError: true };
      const claudeToolUseId = request.params._meta?.["claudecode/toolUseId"];
      const callId =
        typeof claudeToolUseId === "string" && claudeToolUseId.length > 0
          ? claudeToolUseId
          : randomUUID();
      const result = await deps.toolExecutor.executeTool(
        { id: callId, name, arguments: args },
        {
          threadId: scope.threadId,
          turnId: scope.turnId,
          responseIdentity: { modelResponseId: flowMcpResponseId(scope.turnId) },
          commandOwner: { accountId: scope.userId, projectId: scope.projectId },
          agentSlug,
          signal: ctx.mcpReq.signal,
        },
      );
      return {
        content: await Promise.all(result.content.map((part) => toMcpContentBlock(part, scope))),
        isError: result.isError ?? false,
        _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
      };
    });
    return server;
  }

  function serverForAccount(auth: Extract<Authorized, { kind: "account" }>): Server {
    const server = new Server(
      { name: "meridian-flow", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
      const coreTools = deps.toolRegistry
        .getDefinitions()
        .filter(({ name }) => MCP_TOOL_NAMES.has(name))
        .map(({ name, description, inputSchema }) => ({
          name,
          description,
          inputSchema: withSpaceArgument(inputSchema as Record<string, unknown>),
          ...(ALWAYS_READ_ONLY_TOOLS.has(name) ? { annotations: { readOnlyHint: true } } : {}),
        }));
      return {
        tools: [SPACE_TOOL_DEFINITION, ...coreTools],
      };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: rawArgs = {} } = request.params;
      const args = rawArgs as Record<string, unknown>;

      if (name === "space") {
        if (args.command !== "list") {
          return {
            content: [{ type: "text", text: 'Invalid command. Use space(command: "list").' }],
            isError: true,
          };
        }
        const { visible } = await listAccessibleSpaces(auth.userId);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                {
                  spaces: visible.map((space) => ({
                    id: space.id,
                    name: space.name,
                    role: space.role,
                  })),
                },
                null,
                2,
              ),
            },
          ],
          isError: false,
        };
      }

      if (!MCP_TOOL_NAMES.has(name)) {
        return { content: [{ type: "text", text: `Tool not found: ${name}.` }], isError: true };
      }

      const spaceArg =
        typeof args.space === "string" && args.space.trim().length > 0
          ? args.space.trim()
          : undefined;
      const { space: _strippedSpace, ...toolArgs } = args;

      const resolvedSpace = await resolveSpaceForAccount(auth.userId, spaceArg);
      if (!resolvedSpace.ok) {
        return {
          content: [{ type: "text", text: resolvedSpace.message }],
          isError: true,
        };
      }

      const projectId = resolvedSpace.project.id;
      let thread: Thread;
      try {
        await requireSpaceRole({ projects: deps.projects }, projectId, auth.userId, "read");
        thread = await resolveOrCreateChangeLogThread(auth.userId, projectId, auth.clientLabel);
      } catch (error) {
        if (error instanceof HTTPError && error.status === 403) {
          return {
            content: [
              {
                type: "text",
                text: "You need edit access to this Space to run MCP tools in it.",
              },
            ],
            isError: true,
          };
        }
        throw error;
      }

      const { agentSlug, tools } = await exposedTools(thread);
      if (!tools.has(name)) {
        return {
          content: [
            {
              type: "text",
              text: `Tool "${name}" is not available under this Space change log's Agent policy.`,
            },
          ],
          isError: true,
        };
      }

      const claudeToolUseId = request.params._meta?.["claudecode/toolUseId"];
      const callId =
        typeof claudeToolUseId === "string" && claudeToolUseId.length > 0
          ? claudeToolUseId
          : randomUUID();

      const executeWithTurn = (turnId: TurnId) =>
        deps.toolExecutor.executeTool(
          { id: callId, name, arguments: toolArgs },
          {
            threadId: thread.id,
            turnId,
            responseIdentity: { modelResponseId: flowMcpResponseId(turnId) },
            commandOwner: { accountId: auth.userId, projectId },
            agentSlug,
            signal: ctx.mcpReq.signal,
          },
        );

      const result = isReadOnlyToolCall(name, toolArgs)
        ? await executeWithTurn(randomUUID() as TurnId)
        : (
            await deps.delivery.runExternalTurn({
              threadId: thread.id,
              toolCall: { id: callId, name, arguments: toolArgs },
              metadata: { mcpClientLabel: auth.clientLabel },
              signal: ctx.mcpReq.signal,
              execute: ({ turn }) => executeWithTurn(turn.id),
            })
          ).result;

      return {
        content: await Promise.all(
          result.content.map((part) =>
            toMcpContentBlock(part, { projectId, threadId: thread.id, userId: auth.userId }),
          ),
        ),
        isError: result.isError ?? false,
        _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
      };
    });
    return server;
  }

  const handler = createMcpHandler(({ authInfo }) => {
    const auth = authInfo?.extra as Authorized;
    return auth.kind === "hosted" ? serverForHosted(auth) : serverForAccount(auth);
  });

  async function authorizeHosted(token: string): Promise<Authorized | Response> {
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
      return { kind: "hosted", scope, thread };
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

  async function authorizeAccountGates(
    userId: UserId,
    clientId: string,
    clientLabel: string | null,
    grantSid: string | null,
  ): Promise<Authorized | Response> {
    try {
      checkRateLimit(userId);
    } catch (error) {
      if (error instanceof HTTPError && error.status === 429) {
        return Response.json(
          { error: "Too many requests" },
          { status: 429, headers: error.headers },
        );
      }
      throw error;
    }
    const subscribed = await deps.isSubscribed(userId);
    if (!subscribed) {
      return forbiddenJsonResponse(
        "An active Meridian Flow subscription is required for Laptop MCP.",
      );
    }
    let resolvedLabel = clientLabel ?? DEFAULT_MCP_CLIENT_LABEL;
    if (deps.connectedApps) {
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
      resolvedLabel = access.clientLabel;
    }
    return { kind: "account", userId, clientLabel: resolvedLabel };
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
    const devClient = resolveDevMcpClient(await extractMcpInitializeClientName(request));
    return authorizeAccountGates(userId, devClient.clientId, devClient.clientLabel, null);
  }

  async function authorize(request: Request): Promise<Authorized | Response> {
    const header = request.headers.get("authorization");
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) {
      return oauthChallengeResponse("Authorization required");
    }
    if (token.startsWith("fmcp1.")) {
      return authorizeHosted(token);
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
    const user = await deps.users.findByExternalId(verified.token.externalUserId);
    if (!user) {
      return forbiddenJsonResponse(
        "No Meridian Flow account found for this sign-in. Sign in to Meridian Flow in your browser once, then reconnect.",
      );
    }
    const initializeClientName = await extractMcpInitializeClientName(request);
    const clientLabel = resolveMcpClientLabel(verified.token.clientId, initializeClientName);
    return authorizeAccountGates(
      user.id,
      verified.token.clientId,
      clientLabel,
      verified.token.grantSid,
    );
  }

  return {
    tokens: deps.tokens,
    async fetch(request) {
      const authorized = await authorize(request);
      if (authorized instanceof Response) return authorized;
      const clientId = authorized.kind === "hosted" ? authorized.scope.userId : authorized.userId;
      return handler.fetch(request, {
        authInfo: {
          token: "",
          clientId,
          scopes: [],
          extra: { ...authorized },
        },
      });
    },
    protectedResourceMetadataResponse(request) {
      return protectedResourceMetadataHttpResponse(request, oauth);
    },
    close: () => handler.close(),
  };
}
