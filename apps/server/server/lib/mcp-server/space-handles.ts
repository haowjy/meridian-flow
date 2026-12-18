import type { AgentCatalog, AgentCatalogItem, AgentSelection } from "@meridian/contracts/agents";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { CONNECTED_APP_METADATA_KEY, NO_OVERRIDES, type Thread } from "@meridian/contracts/threads";
import type { CallToolResult, ListToolsResult } from "@modelcontextprotocol/server";
import { HTTPError } from "nitro/h3";
import type { EventSink } from "../../domains/observability/index.js";
import type { AgentRevisionStore, BoundAgentCatalog } from "../../domains/packages/index.js";
import type { ProjectRepository, WorkRepository } from "../../domains/projects/index.js";
import {
  composeConnectedAppGuide,
  type ToolRegistry,
  type WorkContextReader,
} from "../../domains/runtime/index.js";
import type { ThreadRepositories, ThreadRepository } from "../../domains/threads/ports/index.js";
import { createThreadForProject } from "../thread-creation.js";
import { CONNECTED_APP_MCP_POLICY, mcpToolList } from "./tool-list.js";

const HEX_PREFIX_PATTERN = /^[0-9a-f]{4,32}$/;

export const SPACE_TOOL_DEFINITION: ListToolsResult["tools"][number] = {
  name: "space",
  description:
    'List your Meridian Flow Spaces or open one to get a chat handle (e.g. "a3f2:c14"). Call space(command: "open") before using other Space tools; it also returns the guide for working in that Space. Open each Space you work in: every open gives that Space its own chat handle.',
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

function compactSpaceId(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

/**
 * Normalizes a chat handle as the model typed it (`A3F2:@c14` → `a3f2:c14`), or null when it isn't
 * one. A handle is only ever looked up whole, against the handle its chat was issued.
 */
export function parseChatHandle(value: string): string | null {
  const parts = value.trim().split(":");
  if (parts.length !== 2) return null;
  const prefix = compactSpaceId((parts[0] as string).trim());
  const ref = (parts[1] as string).trim().replace(/^@/, "");
  if (!HEX_PREFIX_PATTERN.test(prefix) || ref.length === 0) return null;
  return `${prefix}:${ref}`;
}

/**
 * The chat a handle was issued for, while `userId` may still read it. Tool calls and every Events
 * send go through this one rule.
 */
export async function findChatByHandle(
  threads: Pick<ThreadRepository, "findConnectedAppChat">,
  userId: UserId,
  rawChat: string,
): Promise<Thread | null> {
  const handle = parseChatHandle(rawChat);
  return handle ? threads.findConnectedAppChat(userId, handle) : null;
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
  workRepo: WorkRepository;
  threadRepos: Pick<ThreadRepositories, "threads" | "threadWorks" | "transaction">;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  agentRevisions: AgentRevisionStore;
  agentCatalog: BoundAgentCatalog;
  toolRegistry: ToolRegistry;
  eventSink: EventSink;
}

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

  /** Handles issued before handles were recorded on the chat resolve to nothing. */
  async function resolveMcpChatHandle(
    userId: UserId,
    rawChat: string,
  ): Promise<{ ok: true; thread: Thread } | { ok: false; message: string }> {
    const thread = await findChatByHandle(deps.threadRepos.threads, userId, rawChat);
    if (!thread)
      return {
        ok: false,
        message:
          'Unknown chat, or one that was deleted or is no longer shared with you. Call space(command: "open") to open a Space and start a new chat.',
      };
    return { ok: true, thread };
  }

  /**
   * The shortest Space prefix `space list` shows, lengthened past any handle this user's chats were
   * already issued: a Space can share a prefix with one the user has since left.
   */
  async function issueHandle(thread: Thread, allProjectIds: readonly string[]): Promise<string> {
    const space = compactSpaceId(thread.projectId);
    for (
      let len = spaceShortId(thread.projectId, allProjectIds).length;
      len <= space.length;
      len++
    ) {
      const handle = `${space.slice(0, len)}:${thread.ref}`;
      if (await deps.threadRepos.threads.claimConnectedAppHandle(thread.id, handle)) return handle;
    }
    throw new Error(`No free connected-app chat handle for ${thread.id}`);
  }

  async function createSessionThread(
    userId: UserId,
    projectId: ProjectId,
    clientLabel: string,
    title: string | undefined,
    agent: ChatAgent | null,
  ): Promise<Thread> {
    const trimmedTitle = title?.trim();
    const resolvedTitle = trimmedTitle && trimmedTitle.length > 0 ? trimmedTitle : clientLabel;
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
        metadata: {
          [CONNECTED_APP_METADATA_KEY]: {
            clientLabel,
          },
        },
      },
    );
  }

  async function handleSpaceToolCall(
    auth: { userId: UserId; clientLabel: string },
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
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
      if (!thread.ref) {
        throw new Error(`MCP session thread missing ref: ${thread.id}`);
      }
      const chat = await issueHandle(thread, resolvedSpace.allProjectIds);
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
