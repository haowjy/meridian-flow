import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { NO_OVERRIDES, readConnectedApp, type Thread } from "@meridian/contracts/threads";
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
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { createThreadForProject } from "../thread-creation.js";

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
    },
    required: ["command"],
    additionalProperties: false,
  },
};

function compactSpaceId(id: string): string {
  return id.replace(/-/g, "").toLowerCase();
}

/** `a3f2:c14` names `c14` when `a3f2` is a prefix of the chat's Space; anything else is unchanged. */
export function localThreadRef(value: string, projectId: string): string {
  const separator = value.indexOf(":");
  if (separator < 0) return value;
  const prefix = compactSpaceId(value.slice(0, separator).trim());
  if (!HEX_PREFIX_PATTERN.test(prefix) || !compactSpaceId(projectId).startsWith(prefix)) {
    return value;
  }
  return value.slice(separator + 1).trim();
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
        readConnectedApp(candidate.metadata) !== null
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
        overrides: NO_OVERRIDES,
        metadata: {
          connectedApp: {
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
      const [binding, workspace, guide] = await Promise.all([
        deps.workContext.readBinding(thread.id),
        deps.workContext.renderWorkspace({ threadId: thread.id }),
        composeConnectedAppGuide({
          thread,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
          threads: deps.threadRepos.threads,
          toolRegistry: deps.toolRegistry,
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
