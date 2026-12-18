import { randomUUID } from "node:crypto";
import { projectToolPolicy, type ToolPolicy } from "@meridian/contracts/agents";
import { devAuthAppliesToRequest } from "@meridian/contracts/dev-auth";
import type { ProjectId, TurnBlockId, TurnId, UserId } from "@meridian/contracts/runtime";
import {
  isTerminalTurnStatus,
  type JsonObject,
  mediaRefAddress,
  NO_OVERRIDES,
  readMcpChangeLog,
  type Thread,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import { inlineMediaBytes, type Tool } from "@meridian-flow/runtime/gateway";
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
import { type ConnectedAppStore, DEFAULT_MCP_CLIENT_LABEL } from "../../domains/mcp/index.js";
import type { NoticePort } from "../../domains/notices/index.js";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../domains/observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import {
  type ProjectRepository,
  requireSpaceRole,
  type UserRepository,
  type WorkRepository,
} from "../../domains/projects/index.js";
import {
  createMcpFrontierLookups,
  type DocumentEvidence,
  describeMedia,
  type ExternalTurnDelivery,
  formatNotices,
  INLINE_MEDIA_BYTES,
  type LinkWindow,
  MediaResolutionError,
  type MediaResolverPort,
  type ResolvedMedia,
  recordStoredResult,
  resolveAgentThreadTurnContext,
  systemUpdate,
  type ToolExecutor,
  type ToolMcpOverride,
  type ToolRegistration,
  type ToolRegistry,
  type WorkContextReader,
} from "../../domains/runtime/index.js";
import { requireThreadOwner } from "../../domains/threads/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import type { ResolvedExternalUser } from "../auth.js";
import { limitUser } from "../rate-limit.js";
import { createThreadForProject } from "../thread-creation.js";
import {
  createWorkOsJwtVerifier,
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

type McpSurface = "hosted" | "account";

// Account tools/list arrives before space open, so it has no chat; project No Agent's policy
// (edit permission, no skills) the same way in-app threads do.
const ACCOUNT_MCP_POLICY: ToolPolicy = new Set(
  [...projectToolPolicy({}, "primary", "edit")].filter((name) => name !== "skill"),
);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_PREFIX_PATTERN = /^[0-9a-f]{4,32}$/;

const BYTES_ONLY_WINDOW: LinkWindow = { startMs: 0, lengthSeconds: 0 };

type McpContentBlock = CallToolResult["content"][number];

const ACCOUNT_MCP_INSTRUCTIONS =
  'Call space(command: "open") once at the start of a conversation to open a Meridian Flow Space and get a `chat` handle (e.g. "a3f2:c14"), then pass `chat` on every other Space tool call. To work in a second Space, call space(command: "open", space: "...") again for that Space.';

const SPACE_TOOL_DEFINITION: ListToolsResult["tools"][number] = {
  name: "space",
  description:
    'List your Meridian Flow Spaces or open one to get a chat handle (e.g. "a3f2:c14"). Call space(command: "open") before using other Space tools.',
  inputSchema: {
    type: "object",
    properties: {
      command: {
        type: "string",
        enum: ["list", "open"],
        description: 'Command to run ("list" or "open").',
      },
      space: {
        type: "string",
        description: 'Space ID or exact name for "open" (optional if you only have one Space).',
      },
      title: {
        type: "string",
        description:
          'Short task label shown in Flow\'s sidebar (e.g. "Tighten Ch 3 dialogue"); defaults to client label.',
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

function compactSpaceId(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

export function spaceShortId(targetId: string, allSpaceIds: readonly string[]): string {
  const target = compactSpaceId(targetId);
  const others = allSpaceIds.map(compactSpaceId).filter((id) => id !== target);
  let len = Math.min(4, target.length);
  while (len < target.length) {
    const candidate = target.slice(0, len);
    if (!others.some((other) => other.startsWith(candidate))) {
      return candidate;
    }
    len += 1;
  }
  return target;
}

export function formatMcpChatHandle(
  projectId: string,
  ref: string,
  allUserProjectIds: readonly string[],
): string {
  return `${spaceShortId(projectId, allUserProjectIds)}:${ref}`;
}

function readMcpWorkspaceFingerprint(metadata: Thread["metadata"]): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const mcpChangeLog = (metadata as Record<string, unknown>).mcpChangeLog;
  if (!mcpChangeLog || typeof mcpChangeLog !== "object" || Array.isArray(mcpChangeLog)) {
    return undefined;
  }
  const fp = (mcpChangeLog as Record<string, unknown>).lastWorkspaceFingerprint;
  return typeof fp === "string" && fp.length > 0 ? fp : undefined;
}

function isReadOnlyMcpCall(registration: ToolRegistration, args: Record<string, unknown>): boolean {
  const readOnly = registration.mcp?.readOnly;
  if (readOnly === true) return true;
  if (typeof readOnly === "function") return readOnly(args as JsonObject);
  return false;
}

function applyAccountFixedArgs(
  registration: ToolRegistration,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const fixed = registration.mcp?.accountFixedArgs;
  return fixed ? { ...args, ...fixed } : args;
}

function applyMcpDescription(
  description: string,
  override?: ToolMcpOverride["description"],
): string {
  if (!override) return description;
  if ("replace" in override) return override.replace;
  return description ? `${description} ${override.append}` : override.append;
}

function omitSchemaKeys(
  schema: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  if (keys.length === 0) return schema;
  const hidden = new Set(keys);
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? Object.fromEntries(
          Object.entries(schema.properties as Record<string, unknown>).filter(
            ([key]) => !hidden.has(key),
          ),
        )
      : schema.properties;
  const required = Array.isArray(schema.required)
    ? schema.required.filter((entry) => typeof entry === "string" && !hidden.has(entry))
    : schema.required;
  return {
    ...schema,
    ...(properties !== undefined ? { properties } : {}),
    ...(required !== undefined ? { required } : {}),
  };
}

function withChatArgument(
  schema: Record<string, unknown>,
): ListToolsResult["tools"][number]["inputSchema"] {
  const properties =
    typeof schema.properties === "object" &&
    schema.properties !== null &&
    !Array.isArray(schema.properties)
      ? { ...(schema.properties as Record<string, unknown>) }
      : {};
  properties.chat = {
    type: "string",
    description: 'Chat handle returned by space(command: "open") (e.g. "a3f2:c14").',
  };
  const existingRequired = Array.isArray(schema.required)
    ? schema.required.filter((entry): entry is string => typeof entry === "string")
    : [];
  const required = existingRequired.includes("chat")
    ? existingRequired
    : [...existingRequired, "chat"];
  return {
    ...schema,
    properties,
    required,
  } as ListToolsResult["tools"][number]["inputSchema"];
}

function isMcpToolOffered(
  registration: ToolRegistration | undefined,
  surface: McpSurface,
  policy: ToolPolicy,
): registration is ToolRegistration & { mcp: ToolMcpOverride } {
  if (registration?.execution.type !== "server") return false;
  if (!registration.mcp?.offered) return false;
  if (!policy.has(registration.definition.name)) return false;
  if (surface === "hosted" && registration.capability !== undefined) return false;
  return true;
}

function projectMcpTool(
  definition: Tool,
  mcp: ToolMcpOverride,
  surface: McpSurface,
): ListToolsResult["tools"][number] {
  const rawSchema = definition.inputSchema as Record<string, unknown>;
  const inputSchema =
    surface === "account"
      ? withChatArgument(
          omitSchemaKeys(rawSchema, mcp.accountFixedArgs ? Object.keys(mcp.accountFixedArgs) : []),
        )
      : (rawSchema as ListToolsResult["tools"][number]["inputSchema"]);
  return {
    name: definition.name,
    description: applyMcpDescription(definition.description, mcp.description),
    inputSchema,
    ...(mcp.readOnly === true ? { annotations: { readOnlyHint: true } } : {}),
  };
}

async function mcpToolList(input: {
  toolRegistry: ToolRegistry;
  surface: McpSurface;
  userId: UserId;
  policy: ToolPolicy;
}): Promise<ListToolsResult["tools"]> {
  const { toolRegistry, surface, userId, policy } = input;
  const seen = new Set<string>();
  const candidates: Array<ToolRegistration & { mcp: ToolMcpOverride }> = [];

  for (const def of toolRegistry.getDefinitions()) {
    seen.add(def.name);
    const registration = toolRegistry.getRegistration(def.name);
    if (isMcpToolOffered(registration, surface, policy)) {
      candidates.push(registration);
    }
  }
  for (const name of policy) {
    if (seen.has(name)) continue;
    const registration = toolRegistry.getRegistration(name);
    if (registration?.advertise === false && isMcpToolOffered(registration, surface, policy)) {
      candidates.push(registration);
    }
  }

  const resolved = await Promise.all(
    candidates.map(async (registration) => {
      const def = registration.definitionForUser
        ? await registration.definitionForUser(userId)
        : registration.definition;
      return def ? projectMcpTool(def, registration.mcp, surface) : null;
    }),
  );
  return resolved.filter((tool): tool is ListToolsResult["tools"][number] => tool !== null);
}

async function resolveMcpTool(input: {
  toolRegistry: ToolRegistry;
  surface: McpSurface;
  userId: UserId;
  policy: ToolPolicy;
  name: string;
}): Promise<ToolRegistration | null> {
  const { toolRegistry, surface, userId, policy, name } = input;
  const registration = toolRegistry.getRegistration(name);
  if (!isMcpToolOffered(registration, surface, policy)) return null;
  if (registration.definitionForUser) {
    const def = await registration.definitionForUser(userId);
    if (!def) return null;
  }
  return registration;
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
  provisionUser: (user: ResolvedExternalUser) => Promise<UserId>;
  resolveWorkOsUser: (externalUserId: string) => Promise<ResolvedExternalUser | null>;
  projects: ProjectRepository;
  workRepo: WorkRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "turns" | "threadWorks" | "transaction">;
  blocks: Pick<ThreadRepositories["blocks"], "listByIds">;
  documentEvidence: DocumentEvidence;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  notices: Pick<NoticePort, "peek" | "consume">;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  toolRegistry: ToolRegistry;
  toolExecutor: ToolExecutor;
  mediaResolver: MediaResolverPort;
  delivery: ExternalTurnDelivery;
  eventSink: EventSink;
  connectedApps: Pick<ConnectedAppStore, "verifyAndRecordAccess">;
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

  function oauthChallengeResponse(message: string): Response {
    if (!resourceMetadataUrl) return plainUnauthorizedResponse();
    return bearerAuthChallengeResponse(new OAuthError(OAuthErrorCode.InvalidToken, message), {
      resourceMetadataUrl,
    });
  }

  async function hostedThreadContext(thread: Thread) {
    const agent = await resolveAgentThreadTurnContext({
      thread,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      threads: deps.threadRepos.threads,
      toolRegistry: deps.toolRegistry,
      baseTools: undefined,
    });
    return { agentSlug: agent.agentSlug, policy: agent.toolPolicy };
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
    const raw = await deps.projects.listByUser(userId);
    const all = [...raw].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
    );
    const nonPersonal = all.filter((project) => !project.isPersonal);
    const visible = nonPersonal.length > 0 ? nonPersonal : all;
    return { all, visible };
  }

  function formatSpacesList(
    spaces: ReadonlyArray<{ id: string; name: string; role: string }>,
    allProjectIds: readonly string[],
  ): string {
    return spaces
      .map(
        (space) =>
          `- ${space.name} (id: ${spaceShortId(space.id, allProjectIds)}, role: ${space.role})`,
      )
      .join("\n");
  }

  async function resolveSpaceForAccount(
    userId: UserId,
    spaceArg: string | undefined,
  ): Promise<
    | {
        ok: true;
        project: { id: ProjectId; name: string; role: string };
        allProjectIds: string[];
      }
    | { ok: false; message: string }
  > {
    const { all, visible } = await listAccessibleSpaces(userId);
    const allProjectIds = all.map((project) => project.id);
    if (spaceArg) {
      const byId = all.find((project) => project.id === spaceArg);
      if (byId)
        return {
          ok: true,
          project: { id: byId.id as ProjectId, name: byId.name, role: byId.role },
          allProjectIds,
        };
      const exactNameMatches = all.filter((project) => project.name === spaceArg);
      if (exactNameMatches.length === 1 && exactNameMatches[0]) {
        const match = exactNameMatches[0];
        return {
          ok: true,
          project: { id: match.id as ProjectId, name: match.name, role: match.role },
          allProjectIds,
        };
      }
      if (exactNameMatches.length > 1) {
        return {
          ok: false,
          message: `Multiple Spaces are named "${spaceArg}". Pass the Space ID instead:\n${formatSpacesList(exactNameMatches, allProjectIds)}`,
        };
      }
      const normalizedPrefix = compactSpaceId(spaceArg);
      if (HEX_PREFIX_PATTERN.test(normalizedPrefix)) {
        const byPrefix = all.find((project) =>
          compactSpaceId(project.id).startsWith(normalizedPrefix),
        );
        if (byPrefix) {
          return {
            ok: true,
            project: { id: byPrefix.id as ProjectId, name: byPrefix.name, role: byPrefix.role },
            allProjectIds,
          };
        }
      }
      if (visible.length === 0) {
        return {
          ok: false,
          message: `Space "${spaceArg}" not found. You do not have any Spaces yet.`,
        };
      }
      return {
        ok: false,
        message: `Space "${spaceArg}" not found. Available Spaces:\n${formatSpacesList(visible, allProjectIds)}\nPass the Space ID or exact name in the \`space\` argument.`,
      };
    }

    if (visible.length === 1 && visible[0]) {
      const only = visible[0];
      return {
        ok: true,
        project: { id: only.id as ProjectId, name: only.name, role: only.role },
        allProjectIds,
      };
    }
    if (visible.length === 0) {
      return { ok: false, message: "You do not have any Meridian Flow Spaces yet." };
    }
    return {
      ok: false,
      message: `Multiple Spaces are available. Pass the \`space\` argument with a Space ID or exact name:\n${formatSpacesList(visible, allProjectIds)}`,
    };
  }

  async function resolveMcpChatHandle(
    userId: UserId,
    rawChat: string,
  ): Promise<{ ok: true; thread: Thread } | { ok: false; message: string }> {
    const unknownError =
      'Unknown or deleted chat. Call space(command: "open") to open a Space and start a new session.';
    const trimmed = rawChat.trim();
    const parts = trimmed.split(":");
    if (parts.length !== 2) {
      return { ok: false, message: unknownError };
    }
    const [rawPrefix, rawRef] = parts as [string, string];
    const prefix = compactSpaceId(rawPrefix.trim());
    const ref = rawRef.trim().replace(/^@/, "");
    if (!HEX_PREFIX_PATTERN.test(prefix) || ref.length === 0) {
      return { ok: false, message: unknownError };
    }

    // A handle minted before the user joined a Space sharing its prefix must keep resolving, so
    // try every matching Space (earliest first) instead of trusting the first match.
    const { all } = await listAccessibleSpaces(userId);
    for (const space of all) {
      if (!compactSpaceId(space.id).startsWith(prefix)) continue;
      const candidate = await deps.threadRepos.threads.findReadableByRef(
        { projectId: space.id as ProjectId, userId },
        ref,
      );
      if (
        candidate &&
        candidate.userId === userId &&
        readMcpChangeLog(candidate.metadata) !== null
      ) {
        return { ok: true, thread: candidate };
      }
    }
    return { ok: false, message: unknownError };
  }

  async function createSessionThread(
    userId: UserId,
    projectId: ProjectId,
    clientLabel: string,
    title?: string,
  ): Promise<Thread> {
    const trimmedTitle = title?.trim();
    const resolvedTitle =
      trimmedTitle && trimmedTitle.length > 0
        ? trimmedTitle
        : clientLabel === DEFAULT_MCP_CLIENT_LABEL
          ? "Local edits"
          : clientLabel;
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
        title: resolvedTitle,
        overrides: NO_OVERRIDES,
        metadata: {
          mcpChangeLog: {
            clientLabel,
          },
        },
      },
    );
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
      const { policy } = await hostedThreadContext(thread);
      const tools = await mcpToolList({
        toolRegistry: deps.toolRegistry,
        surface: "hosted",
        userId: thread.userId,
        policy,
      });
      return { tools };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: args = {} } = request.params;
      const { agentSlug, policy } = await hostedThreadContext(thread);
      const registration = await resolveMcpTool({
        toolRegistry: deps.toolRegistry,
        surface: "hosted",
        userId: thread.userId,
        policy,
        name,
      });
      if (!registration)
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
          ...(scope.workBinding ? { workBinding: scope.workBinding } : {}),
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
      { capabilities: { tools: {} }, instructions: ACCOUNT_MCP_INSTRUCTIONS },
    );
    server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
      const coreTools = await mcpToolList({
        toolRegistry: deps.toolRegistry,
        surface: "account",
        userId: auth.userId,
        policy: ACCOUNT_MCP_POLICY,
      });
      return {
        tools: [SPACE_TOOL_DEFINITION, ...coreTools],
      };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: rawArgs = {} } = request.params;
      const args = rawArgs as Record<string, unknown>;

      if (name === "space") {
        if (args.command === "list") {
          const { all, visible } = await listAccessibleSpaces(auth.userId);
          const allProjectIds = all.map((project) => project.id);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    spaces: visible.map((space) => ({
                      id: spaceShortId(space.id, allProjectIds),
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
        if (args.command === "open") {
          const spaceArg =
            typeof args.space === "string" && args.space.trim().length > 0
              ? args.space.trim()
              : undefined;
          const titleArg =
            typeof args.title === "string" && args.title.trim().length > 0
              ? args.title.trim()
              : undefined;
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
            thread = await createSessionThread(auth.userId, projectId, auth.clientLabel, titleArg);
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
          if (!thread.ref) {
            throw new Error(`MCP session thread missing ref: ${thread.id}`);
          }
          const chat = formatMcpChatHandle(projectId, thread.ref, resolvedSpace.allProjectIds);
          const [binding, workspace] = await Promise.all([
            deps.workContext.readBinding(thread.id),
            deps.workContext.renderWorkspace({ threadId: thread.id }),
          ]);
          if (binding.workspaceFingerprint) {
            await deps.threadRepos.threads.setMcpWorkspaceFingerprint(
              thread.id,
              binding.workspaceFingerprint,
            );
          }
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify(
                  {
                    chat,
                    space: resolvedSpace.project.name,
                    workspace,
                  },
                  null,
                  2,
                ),
              },
            ],
            isError: false,
          };
        }
        return {
          content: [
            {
              type: "text",
              text: 'Invalid command. Use space(command: "list") or space(command: "open").',
            },
          ],
          isError: true,
        };
      }

      const registration = await resolveMcpTool({
        toolRegistry: deps.toolRegistry,
        surface: "account",
        userId: auth.userId,
        policy: ACCOUNT_MCP_POLICY,
        name,
      });
      if (!registration) {
        return { content: [{ type: "text", text: `Tool not found: ${name}.` }], isError: true };
      }

      const chatArg = typeof args.chat === "string" ? args.chat.trim() : "";
      const { chat: _strippedChat, space: _strippedSpace, ...strippedArgs } = args;
      const toolArgs = applyAccountFixedArgs(registration, strippedArgs);

      if (!chatArg) {
        return {
          content: [
            {
              type: "text",
              text: 'Missing chat handle. Call space(command: "open") first to open a Space and get a `chat` handle (e.g. "a3f2:c14"), then pass it in the `chat` argument.',
            },
          ],
          isError: true,
        };
      }

      const resolvedChat = await resolveMcpChatHandle(auth.userId, chatArg);
      if (!resolvedChat.ok) {
        return {
          content: [
            {
              type: "text",
              text: resolvedChat.message,
            },
          ],
          isError: true,
        };
      }
      const thread = resolvedChat.thread;

      // resolveMcpChatHandle only matches Spaces the user is a member of right now, which is
      // the "read" role, so a revoked membership already fails there.
      const projectId = thread.projectId as ProjectId;
      const lastFp = readMcpWorkspaceFingerprint(thread.metadata);

      const claudeToolUseId = request.params._meta?.["claudecode/toolUseId"];
      const callId =
        typeof claudeToolUseId === "string" && claudeToolUseId.length > 0
          ? claudeToolUseId
          : randomUUID();

      const executeWithTurn = (
        turnId: TurnId,
        workBinding?: import("@meridian/contracts/threads").ThreadWorkBinding,
      ) => {
        const { frontiers, shownNames } = createMcpFrontierLookups(
          {
            documentEvidence: deps.documentEvidence,
            eventSink: deps.eventSink,
            blocks: deps.blocks,
          },
          thread.id,
          turnId,
        );
        return deps.toolExecutor.executeTool(
          { id: callId, name, arguments: toolArgs },
          {
            threadId: thread.id,
            turnId,
            ...(workBinding ? { workBinding } : {}),
            responseIdentity: { modelResponseId: flowMcpResponseId(turnId) },
            commandOwner: { accountId: auth.userId, projectId },
            agentSlug: null,
            authorLabel: auth.clientLabel,
            frontiers,
            shownNames,
            writeTargetApplies: "immediate",
            signal: ctx.mcpReq.signal,
          },
        );
      };

      let result: Awaited<ReturnType<typeof executeWithTurn>>;
      if (isReadOnlyMcpCall(registration, toolArgs)) {
        const readTurnId = randomUUID() as TurnId;
        result = await executeWithTurn(readTurnId);
        if (result.evidence) {
          await recordStoredResult(
            { documentEvidence: deps.documentEvidence, eventSink: deps.eventSink },
            { projectId, threadId: thread.id, turnId: readTurnId },
            randomUUID() as TurnBlockId,
            result.evidence,
          );
        }
      } else {
        const external = await deps.delivery.runExternalTurn({
          threadId: thread.id,
          toolCall: { id: callId, name, arguments: toolArgs },
          metadata: { mcpClientLabel: auth.clientLabel },
          signal: ctx.mcpReq.signal,
          execute: ({ turn }) =>
            executeWithTurn(
              turn.id,
              turn.workId ? { workId: turn.workId, draftId: turn.draftId } : undefined,
            ),
        });
        result = external.result;
        if (result.evidence) {
          await recordStoredResult(
            { documentEvidence: deps.documentEvidence, eventSink: deps.eventSink },
            { projectId, threadId: thread.id, turnId: external.turn.id },
            external.toolResultBlockId,
            result.evidence,
          );
        }
      }

      const [afterBinding, pendingNotices] = await Promise.all([
        deps.workContext.readBinding(thread.id),
        deps.notices.peek(thread.id),
      ]);
      const workspaceChanged =
        name !== "work" &&
        lastFp !== undefined &&
        afterBinding.workspaceFingerprint !== undefined &&
        afterBinding.workspaceFingerprint !== lastFp;
      const updateSections: string[] = [];
      if (workspaceChanged) {
        const workspace = (await deps.workContext.renderWorkspace({ threadId: thread.id })).trim();
        if (workspace) updateSections.push(workspace);
      }
      if (pendingNotices.length > 0) {
        const noticeText = formatNotices(pendingNotices).trim();
        if (noticeText) updateSections.push(noticeText);
      }

      const content = await Promise.all(
        result.content.map((part) =>
          toMcpContentBlock(part, { projectId, threadId: thread.id, userId: auth.userId }),
        ),
      );
      if (updateSections.length > 0) {
        content.push({ type: "text", text: systemUpdate(updateSections.join("\n\n")) });
      }

      if (afterBinding.workspaceFingerprint && afterBinding.workspaceFingerprint !== lastFp) {
        await deps.threadRepos.threads.setMcpWorkspaceFingerprint(
          thread.id,
          afterBinding.workspaceFingerprint,
        );
      }
      if (pendingNotices.length > 0) {
        await deps.notices.consume(pendingNotices.map((notice) => notice.id));
      }

      return {
        content,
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
    return { kind: "account", userId, clientLabel: access.clientLabel };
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
    const initializeClientName = await extractMcpInitializeClientName(request);
    const clientLabel = resolveMcpClientLabel(verified.token.clientId, initializeClientName);
    return authorizeAccountGates(
      userId,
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
