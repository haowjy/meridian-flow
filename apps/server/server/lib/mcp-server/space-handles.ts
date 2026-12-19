import { parseThreadRef } from "@meridian/contracts";
import type { AgentCatalog, AgentCatalogItem, AgentSelection } from "@meridian/contracts/agents";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { CONNECTED_APP_METADATA_KEY, NO_OVERRIDES, type Thread } from "@meridian/contracts/threads";
import type { CallToolResult, ListToolsResult } from "@modelcontextprotocol/server";
import { HTTPError } from "nitro/h3";
import type { EventSink } from "../../domains/observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import type {
  ProjectRepository,
  SpaceSlugs,
  WorkRepository,
} from "../../domains/projects/index.js";
import {
  composeConnectedAppGuide,
  type ToolRegistry,
  type WorkContextReader,
} from "../../domains/runtime/index.js";
import type { ThreadRepositories, ThreadRepository } from "../../domains/threads/ports/index.js";
import { isUuid } from "../../shared/uuid.js";
import { createThreadForProject } from "../thread-creation.js";
import { CONNECTED_APP_MCP_POLICY, mcpToolList } from "./tool-list.js";

export const SPACE_TOOL_DEFINITION: ListToolsResult["tools"][number] = {
  name: "space",
  description:
    'List your Meridian Flow Spaces or open one to get a chat ID (e.g. "ashen-vale/c14"). Call space(command: "open") before using other Space tools; it also returns the guide for working in that Space. Open each Space you work in: every open gives that Space its own chat.',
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
        description:
          'For "open": the Space\'s slug (as space(command: "list") shows it), ID, or exact name (optional if you only have one Space).',
      },
      title: {
        type: "string",
        description:
          "For \"open\": a short label for this task (e.g. \"Tighten Ch 3 dialogue\"), the chat's name in Flow's sidebar. Pass one so the writer can tell your chats apart; without it the chat takes the Agent's name, or your app's.",
      },
      agent: {
        type: "string",
        description:
          'For "open": the name of one of the Space\'s Agents to run this chat on, as the open result lists them. Omit for No Agent.',
      },
    },
    required: ["command"],
    additionalProperties: false,
  },
};

// One lowercase letter and a number from 1, case forgiven and leading zeros dropped (`C014` → `c14`).
const CHAT_HANDLE_PATTERN = /^@?([a-z0-9]+(?:-[a-z0-9]+)*)\/([a-z])0*([1-9]\d*)$/i;

export type ChatHandle = { slug: string; ref: string };

/**
 * A chat ID across Spaces, `<space slug>/<chat ref>`, as the model typed it, or null when it isn't
 * one. The retired `a3f2:c14` and `chat-14` forms and bare UUIDs never parse.
 */
export function parseChatHandle(value: string): ChatHandle | null {
  const match = CHAT_HANDLE_PATTERN.exec(value.trim());
  if (!match?.[1] || !match[2] || !match[3]) return null;
  const slug = match[1].toLowerCase();
  const ref = `${match[2].toLowerCase()}${match[3]}`;
  return isUuid(slug) || !parseThreadRef(ref) ? null : { slug, ref };
}

export function formatChatHandle(handle: ChatHandle): string {
  return `${handle.slug}/${handle.ref}`;
}

/**
 * The connected-app chat a handle names, while `userId` may still read it. Tool calls and every
 * Events send go through this one rule. Only a chat this user opened over MCP answers: an in-app
 * chat's ref names no connected-app chat.
 */
export async function findChatByHandle(
  deps: {
    spaceSlugs: Pick<SpaceSlugs, "resolve">;
    threads: Pick<ThreadRepository, "findConnectedAppChat">;
  },
  userId: UserId,
  rawChat: string,
): Promise<Thread | null> {
  const handle = parseChatHandle(rawChat);
  const projectId = handle && (await deps.spaceSlugs.resolve(handle.slug));
  return handle && projectId
    ? deps.threads.findConnectedAppChat(userId, projectId, handle.ref)
    : null;
}

function formatSpacesList(
  spaces: ReadonlyArray<{ slug: string; name: string; role: string }>,
): string {
  return spaces
    .map((space) => `- ${space.name} (slug: ${space.slug}, role: ${space.role})`)
    .join("\n");
}

export const UNKNOWN_CHAT =
  'Unknown chat, or one that was deleted or is no longer shared with you. Call space(command: "open") to open a Space and start a new chat.';

type ChatAgent = AgentCatalogItem & { selection: AgentSelection };

/** The Agents Flow's chat picker offers: primary ones that are saved and available. */
function chatAgents(catalog: AgentCatalog): ChatAgent[] {
  return catalog.agents.filter(
    (agent): agent is ChatAgent =>
      agent.primary && agent.selection !== null && agent.unavailableReasons.length === 0,
  );
}

function formatAgentChoices(agents: readonly ChatAgent[]): string {
  return agents.length
    ? `Agents this Space's chats can run: ${agents.map((agent) => agent.name).join(", ")}. Omit \`agent\` for No Agent.`
    : "This Space has no Agents to run a chat on. Omit `agent` for No Agent.";
}

/** Matches the picker's name, then the slug, ignoring case. */
function findChatAgent(
  catalog: AgentCatalog,
  wanted: string,
): { ok: true; agent: ChatAgent } | { ok: false; message: string } {
  const key = wanted.toLowerCase();
  const pickable = chatAgents(catalog);
  const matches = (agent: AgentCatalogItem) =>
    agent.name.toLowerCase() === key || agent.slug.toLowerCase() === key;
  const found = pickable.filter(matches);
  if (found.length === 1 && found[0]) return { ok: true, agent: found[0] };
  if (found.length > 1) {
    const bySlug = found.filter((agent) => agent.slug === wanted);
    if (bySlug.length === 1 && bySlug[0]) return { ok: true, agent: bySlug[0] };
    return {
      ok: false,
      message: `Several Agents match "${wanted}": ${found.map((agent) => `${agent.name} (${agent.slug})`).join(", ")}. Pass the one you mean by its slug.`,
    };
  }
  const other = catalog.agents.find(matches);
  const reason = !other
    ? `No Agent named "${wanted}" in this Space.`
    : !other.primary
      ? `${other.name} only runs as a subagent: start it with \`spawn\` from a chat instead.`
      : `${other.name} can't run a chat right now${other.unavailableReasons.length ? `: ${other.unavailableReasons.join("; ")}` : "."}`;
  return { ok: false, message: `${reason} ${formatAgentChoices(pickable)}` };
}

export interface SpaceHandleResolverDeps {
  projects: ProjectRepository;
  spaceSlugs: SpaceSlugs;
  workRepo: WorkRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "threadWorks" | "transaction">;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  toolRegistry: ToolRegistry;
  eventSink: EventSink;
}

type OpenedSpace = { id: ProjectId; name: string; role: string };

export function createSpaceHandleResolver(deps: SpaceHandleResolverDeps) {
  async function listAccessibleSpaces(userId: UserId) {
    const raw = await deps.projects.listByUser(userId);
    const all = [...raw].sort(
      (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id),
    );
    const nonPersonal = all.filter((project) => !project.isPersonal);
    const visible = nonPersonal.length > 0 ? nonPersonal : all;
    return { all, visible };
  }

  async function listed(spaces: ReadonlyArray<OpenedSpace>): Promise<string> {
    return formatSpacesList(await deps.spaceSlugs.withSlugs(spaces));
  }

  /** A UUID, then any slug the Space ever had, then an exact name; only Spaces `userId` may read. */
  async function resolveSpaceForAccount(
    userId: UserId,
    spaceArg: string | undefined,
  ): Promise<{ ok: true; project: OpenedSpace } | { ok: false; message: string }> {
    const { all, visible } = await listAccessibleSpaces(userId);
    const opened = (project: OpenedSpace) => ({
      ok: true as const,
      project: { id: project.id as ProjectId, name: project.name, role: project.role },
    });
    if (spaceArg) {
      const keyed = await deps.spaceSlugs.resolve(spaceArg);
      const byKey = keyed && all.find((project) => project.id === keyed);
      if (byKey) return opened(byKey);
      const exactNameMatches = all.filter((project) => project.name === spaceArg);
      if (exactNameMatches.length === 1 && exactNameMatches[0]) return opened(exactNameMatches[0]);
      if (exactNameMatches.length > 1) {
        return {
          ok: false,
          message: `Multiple Spaces are named "${spaceArg}". Pass the Space's slug instead:\n${await listed(exactNameMatches)}`,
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
        message: `Space "${spaceArg}" not found. Available Spaces:\n${await listed(visible)}\nPass the Space's slug or exact name in the \`space\` argument.`,
      };
    }

    if (visible.length === 1 && visible[0]) return opened(visible[0]);
    if (visible.length === 0) {
      return { ok: false, message: "You do not have any Meridian Flow Spaces yet." };
    }
    return {
      ok: false,
      message: `Multiple Spaces are available. Pass the \`space\` argument with a Space's slug or exact name:\n${await listed(visible)}`,
    };
  }

  async function resolveMcpChatHandle(
    userId: UserId,
    rawChat: string,
  ): Promise<{ ok: true; thread: Thread } | { ok: false; message: string }> {
    const thread = await findChatByHandle(
      { spaceSlugs: deps.spaceSlugs, threads: deps.threadRepos.threads },
      userId,
      rawChat,
    );
    if (!thread) return { ok: false, message: UNKNOWN_CHAT };
    return { ok: true, thread };
  }

  async function createSessionThread(
    userId: UserId,
    projectId: ProjectId,
    clientLabel: string,
    title: string | undefined,
    agent: ChatAgent | null,
  ): Promise<Thread> {
    const trimmedTitle = title?.trim();
    const resolvedTitle =
      trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : (agent?.name ?? clientLabel);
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
        agentSelection: agent?.selection ?? null,
        overrides: NO_OVERRIDES,
        metadata: { [CONNECTED_APP_METADATA_KEY]: { clientLabel } },
      },
    );
  }

  async function handleSpaceToolCall(
    auth: { userId: UserId; clientLabel: string },
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    if (args.command === "list") {
      const { visible } = await listAccessibleSpaces(auth.userId);
      const slugged = await deps.spaceSlugs.withSlugs(visible);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                spaces: slugged.map(({ slug, name, role }) => ({ slug, name, role })),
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
      const agentArg =
        typeof args.agent === "string" && args.agent.trim().length > 0
          ? args.agent.trim()
          : undefined;
      const resolvedSpace = await resolveSpaceForAccount(auth.userId, spaceArg);
      if (!resolvedSpace.ok) {
        return {
          content: [{ type: "text", text: resolvedSpace.message }],
          isError: true,
        };
      }
      const projectId = resolvedSpace.project.id;
      const catalog = await deps.agentCatalog.list(auth.userId, { projectId });
      let agent: ChatAgent | null = null;
      if (agentArg) {
        const found = findChatAgent(catalog, agentArg);
        if (!found.ok) return { content: [{ type: "text", text: found.message }], isError: true };
        agent = found.agent;
      }
      let thread: Thread;
      try {
        thread = await createSessionThread(
          auth.userId,
          projectId,
          auth.clientLabel,
          titleArg,
          agent,
        );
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
      if (!thread.ref) throw new Error(`Connected-app chat ${thread.id} has no ref`);
      const chat = formatChatHandle({
        slug: await deps.spaceSlugs.issue(resolvedSpace.project),
        ref: thread.ref,
      });
      const connectedAppTools = await mcpToolList({
        toolRegistry: deps.toolRegistry,
        surface: "connectedApp",
        userId: auth.userId,
        policy: CONNECTED_APP_MCP_POLICY,
      });
      const [binding, workspace, guide] = await Promise.all([
        deps.workContext.readBinding(thread.id),
        deps.workContext.renderWorkspace({ threadId: thread.id }),
        composeConnectedAppGuide({
          thread,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
          threads: deps.threadRepos.threads,
          toolRegistry: deps.toolRegistry,
          connectedAppTools: new Set(connectedAppTools.map((tool) => tool.name)),
        }),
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
                agent: agent?.name ?? "No Agent",
                agents: chatAgents(catalog).map(({ name, description }) => ({
                  name,
                  description,
                })),
                workspace,
              },
              null,
              2,
            ),
          },
          { type: "text", text: guide },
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

  return {
    listAccessibleSpaces,
    resolveSpaceForAccount,
    resolveMcpChatHandle,
    createSessionThread,
    handleSpaceToolCall,
  };
}
