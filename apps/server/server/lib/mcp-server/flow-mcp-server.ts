import { randomUUID } from "node:crypto";
import {
  isTerminalTurnStatus,
  type Thread,
  toolContentPartText,
} from "@meridian/contracts/threads";
import {
  type CallToolResult,
  createMcpHandler,
  type ListToolsResult,
  Server,
} from "@modelcontextprotocol/server";
import { createError } from "nitro/h3";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import { type ProjectRepository, requireSpaceRole } from "../../domains/projects/index.js";
import {
  CORE_TOOL_NAMES,
  resolveAgentThreadTurnContext,
  type ToolExecutor,
  type ToolRegistry,
} from "../../domains/runtime/index.js";
import { requireThreadOwner } from "../../domains/threads/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import type { FlowMcpScope, FlowMcpTokens } from "./token.js";

export { flowMcpResponseId };

// ask_user suspends the run that owns the turn; it joins once a Flow turn hosts the harness (M2 lane 2B)
const MCP_TOOL_NAMES: ReadonlySet<string> = new Set(
  CORE_TOOL_NAMES.filter((name) => name !== "ask_user"),
);

export interface FlowMcpServerDeps {
  tokens: FlowMcpTokens;
  projects: ProjectRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "turns">;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding">;
  agentCatalog: Pick<BoundAgentCatalog, "followRemovedModel">;
  toolRegistry: ToolRegistry;
  toolExecutor: ToolExecutor;
}

type Authorized = { scope: FlowMcpScope; thread: Thread };

export interface FlowMcpServer {
  tokens: FlowMcpTokens;
  /** Serves one Streamable HTTP request to `/api/projects/:projectId/mcp`. */
  fetch(request: Request, projectId: string): Promise<Response>;
  close(): Promise<void>;
}

export function createFlowMcpServer(deps: FlowMcpServerDeps): FlowMcpServer {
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

  function serverFor({ scope, thread }: Authorized): Server {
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
      const toolResultMeta: Record<string, unknown> = {};
      if (result.result !== undefined) toolResultMeta.result = result.result;
      if (result.metadata !== undefined) toolResultMeta.metadata = result.metadata;
      if (result.blockId !== undefined) toolResultMeta.blockId = result.blockId;
      return {
        content: result.content.map((part) => ({ type: "text", text: toolContentPartText(part) })),
        isError: result.isError ?? false,
        _meta: { "meridian.flow/toolResult": toolResultMeta },
      };
    });
    return server;
  }

  const handler = createMcpHandler(({ authInfo }) => serverFor(authInfo?.extra as Authorized));

  async function authorize(request: Request, projectId: string): Promise<Authorized | null> {
    const header = request.headers.get("authorization");
    const token = header?.match(/^Bearer\s+(\S+)$/i)?.[1];
    const scope = token ? deps.tokens.verify(token) : null;
    if (!scope) return null;
    if (scope.projectId !== projectId)
      throw createError({ statusCode: 403, message: "This token is for another project" });
    // The token fixes which chat and turn; access to them can still end before it expires
    await requireSpaceRole({ projects: deps.projects }, projectId, scope.userId, "read");
    const thread = await requireThreadOwner(deps.threadRepos, scope.threadId, scope.userId);
    if (thread.projectId !== projectId)
      throw createError({ statusCode: 403, message: "This token is for another project" });
    const turn = await deps.threadRepos.turns.findById(scope.turnId);
    if (!turn || turn.threadId !== thread.id || isTerminalTurnStatus(turn.status)) return null;
    return { scope, thread };
  }

  return {
    tokens: deps.tokens,
    async fetch(request, projectId) {
      const authorized = await authorize(request, projectId);
      if (!authorized)
        return new Response("Unauthorized", {
          status: 401,
          headers: { "www-authenticate": 'Bearer realm="meridian-flow"' },
        });
      return handler.fetch(request, {
        authInfo: {
          token: "",
          clientId: authorized.scope.userId,
          scopes: [],
          extra: { ...authorized },
        },
      });
    },
    close: () => handler.close(),
  };
}
