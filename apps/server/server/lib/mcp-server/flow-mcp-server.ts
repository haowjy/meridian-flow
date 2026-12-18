import type { UserId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import {
  type CallToolResult,
  createMcpHandler,
  type ListToolsResult,
  Server,
} from "@modelcontextprotocol/server";
import type { ConnectedAppStore } from "../../domains/mcp/index.js";
import type { EventSink } from "../../domains/observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import type {
  ProjectRepository,
  UserRepository,
  WorkRepository,
} from "../../domains/projects/index.js";
import type { ProviderCredentialsService } from "../../domains/providers/index.js";
import {
  type ChildRunCoordinator,
  type DocumentEvidence,
  type ExternalTurnDelivery,
  type MediaResolverPort,
  resolveAgentThreadTurnContext,
  type ToolExecutor,
  type ToolRegistry,
  type WorkContextReader,
} from "../../domains/runtime/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import type { ResolvedExternalUser } from "../auth.js";
import { limitUser } from "../rate-limit.js";
import { type Authorized, createFlowMcpAuthorizer, type FlowMcpDevAuthConfig } from "./auth.js";
import { createMcpCallExecutor } from "./call-execution.js";
import { type ConnectedAppEvents, EVENTS_CAPABILITIES } from "./events/connected-app-events.js";
import { createMcpMediaBlockConverter } from "./media-blocks.js";
import { type FlowMcpOAuthConfig, protectedResourceMetadataHttpResponse } from "./oauth.js";
import {
  createSpaceHandleResolver,
  formatMcpChatHandle,
  SPACE_TOOL_DEFINITION,
  spaceShortId,
} from "./space-handles.js";
import type { FlowMcpTokens } from "./token.js";
import {
  agentToolLimit,
  CONNECTED_APP_MCP_POLICY,
  mcpToolList,
  resolveMcpTool,
} from "./tool-list.js";

export type { FlowMcpDevAuthConfig } from "./auth.js";
export type { FlowMcpOAuthConfig } from "./oauth.js";
export { resolveFlowMcpOAuthConfig } from "./oauth.js";
export { flowMcpResponseId, formatMcpChatHandle, spaceShortId };

const CONNECTED_APP_MCP_INSTRUCTIONS =
  'Meridian Flow is a cowriting workspace for fiction. Call space(command: "open") first to open a Space and get a `chat` handle and the guide for working in it, then pass `chat` on every other call.';

export interface FlowMcpServerDeps {
  tokens: FlowMcpTokens;
  users: Pick<UserRepository, "findByExternalId">;
  provisionUser: (user: ResolvedExternalUser) => Promise<UserId>;
  resolveWorkOsUser: (externalUserId: string) => Promise<ResolvedExternalUser | null>;
  projects: ProjectRepository;
  workRepo: WorkRepository;
  threadRepos: Pick<
    ThreadRepositories,
    "threads" | "turns" | "threadWorks" | "transaction" | "executionReports" | "readSnapshot"
  >;
  blocks: Pick<ThreadRepositories["blocks"], "listByIds">;
  documentEvidence: DocumentEvidence;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  toolRegistry: ToolRegistry;
  toolExecutor: ToolExecutor;
  mediaResolver: MediaResolverPort;
  delivery: ExternalTurnDelivery;
  childRunCoordinator: ChildRunCoordinator;
  providerCredentials: Pick<ProviderCredentialsService, "readActiveRoute">;
  eventSink: EventSink;
  connectedApps: Pick<ConnectedAppStore, "verifyAndRecordAccess">;
  events: Pick<ConnectedAppEvents, "register">;
  oauth?: FlowMcpOAuthConfig | null;
  devAuth?: FlowMcpDevAuthConfig;
  /** Optional rate-limit override (defaults to `limitUser("mcp", userId)`). */
  checkRateLimit?: (userId: string) => void;
}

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
  const checkRateLimit = deps.checkRateLimit ?? ((userId: string) => limitUser("mcp", userId));

  const authorizer = createFlowMcpAuthorizer({
    tokens: deps.tokens,
    users: deps.users,
    provisionUser: deps.provisionUser,
    resolveWorkOsUser: deps.resolveWorkOsUser,
    projects: deps.projects,
    threadRepos: deps.threadRepos,
    eventSink: deps.eventSink,
    connectedApps: deps.connectedApps,
    oauth,
    devAuth: deps.devAuth,
    checkRateLimit,
  });

  const spaceHandles = createSpaceHandleResolver({
    projects: deps.projects,
    workRepo: deps.workRepo,
    threadRepos: deps.threadRepos,
    workContext: deps.workContext,
    agentRevisions: deps.agentRevisions,
    agentCatalog: deps.agentCatalog,
    toolRegistry: deps.toolRegistry,
    eventSink: deps.eventSink,
  });

  const toMcpContentBlock = createMcpMediaBlockConverter(deps.mediaResolver);

  const callExecutor = createMcpCallExecutor({
    threadRepos: deps.threadRepos,
    blocks: deps.blocks,
    documentEvidence: deps.documentEvidence,
    workContext: deps.workContext,
    toolExecutor: deps.toolExecutor,
    delivery: deps.delivery,
    childRunCoordinator: deps.childRunCoordinator,
    providerCredentials: deps.providerCredentials,
    eventSink: deps.eventSink,
    toMcpContentBlock,
  });

  async function chatAgentContext(thread: Thread) {
    const agent = await resolveAgentThreadTurnContext({
      thread,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      threads: deps.threadRepos.threads,
      toolRegistry: deps.toolRegistry,
      baseTools: undefined,
    });
    return { agentSlug: agent.agentSlug, agentName: agent.agent?.name, policy: agent.toolPolicy };
  }

  function serverForRunner({ scope, thread }: Extract<Authorized, { kind: "runner" }>): Server {
    const server = new Server(
      { name: "meridian-flow", version: "1.0.0" },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
      const { policy } = await chatAgentContext(thread);
      const tools = await mcpToolList({
        toolRegistry: deps.toolRegistry,
        surface: "runner",
        userId: thread.userId,
        policy,
      });
      return { tools };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: args = {} } = request.params;
      const { agentSlug, policy } = await chatAgentContext(thread);
      const registration = await resolveMcpTool({
        toolRegistry: deps.toolRegistry,
        surface: "runner",
        userId: thread.userId,
        policy,
        name,
      });
      if (!registration)
        return { content: [{ type: "text", text: `Tool not found: ${name}.` }], isError: true };
      return callExecutor.executeRunnerCall({
        scope,
        agentSlug,
        name,
        args,
        meta: request.params._meta as Record<string, unknown> | undefined,
        signal: ctx.mcpReq.signal,
      });
    });
    return server;
  }

  function serverForConnectedApp(auth: Extract<Authorized, { kind: "connectedApp" }>): Server {
    const server = new Server(
      { name: "meridian-flow", version: "1.0.0" },
      {
        capabilities: { tools: {}, ...EVENTS_CAPABILITIES },
        instructions: CONNECTED_APP_MCP_INSTRUCTIONS,
      },
    );
    deps.events.register(server, auth, async (chat) => {
      const resolved = await spaceHandles.resolveMcpChatHandle(auth.userId, chat);
      return resolved.ok
        ? { ok: true, threadId: resolved.thread.id }
        : { ok: false, message: resolved.message };
    });
    server.setRequestHandler("tools/list", async (): Promise<ListToolsResult> => {
      const coreTools = await mcpToolList({
        toolRegistry: deps.toolRegistry,
        surface: "connectedApp",
        userId: auth.userId,
        policy: CONNECTED_APP_MCP_POLICY,
      });
      return {
        tools: [SPACE_TOOL_DEFINITION, ...coreTools],
      };
    });
    server.setRequestHandler("tools/call", async (request, ctx): Promise<CallToolResult> => {
      const { name, arguments: rawArgs = {} } = request.params;
      const args = rawArgs as Record<string, unknown>;

      if (name === "space") {
        return spaceHandles.handleSpaceToolCall(auth, args);
      }

      const registration = await resolveMcpTool({
        toolRegistry: deps.toolRegistry,
        surface: "connectedApp",
        userId: auth.userId,
        policy: CONNECTED_APP_MCP_POLICY,
        name,
      });
      if (!registration) {
        return { content: [{ type: "text", text: `Tool not found: ${name}.` }], isError: true };
      }

      const chatArg = typeof args.chat === "string" ? args.chat.trim() : "";
      const { chat: _strippedChat, space: _strippedSpace, ...strippedArgs } = args;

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

      const resolvedChat = await spaceHandles.resolveMcpChatHandle(auth.userId, chatArg);
      if (!resolvedChat.ok) {
        return {
          content: [{ type: "text", text: resolvedChat.message }],
          isError: true,
        };
      }

      // tools/list is fixed per connection, so a chat bound to an Agent can be offered a tool that
      // Agent doesn't use; the call answers with the Agent's limit instead of running.
      const chatAgent = await chatAgentContext(resolvedChat.thread);
      if (!chatAgent.policy.has(name)) {
        return {
          content: [
            { type: "text", text: agentToolLimit(chatAgent.agentName ?? "This Agent", name) },
          ],
          isError: true,
        };
      }

      return callExecutor.executeConnectedAppCall({
        auth,
        thread: resolvedChat.thread,
        agentSlug: chatAgent.agentSlug,
        registration,
        name,
        strippedArgs,
        meta: request.params._meta as Record<string, unknown> | undefined,
        signal: ctx.mcpReq.signal,
      });
    });
    return server;
  }

  const handler = createMcpHandler(({ authInfo }) => {
    const auth = authInfo?.extra as Authorized;
    return auth.kind === "runner" ? serverForRunner(auth) : serverForConnectedApp(auth);
  });

  return {
    tokens: deps.tokens,
    async fetch(request) {
      const authorized = await authorizer.authorize(request);
      if (authorized instanceof Response) return authorized;
      const clientId = authorized.kind === "runner" ? authorized.scope.userId : authorized.userId;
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
