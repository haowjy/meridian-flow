import { randomUUID } from "node:crypto";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import { formatChatHandle, parseChatHandle } from "@meridian/contracts/handles";
import type { ProjectId, TurnBlockId, TurnId, UserId } from "@meridian/contracts/runtime";
import {
  CONNECTED_APP_METADATA_KEY,
  type Thread,
  type ThreadWorkBinding,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { EventSink } from "../../domains/observability/index.js";
import type { ProjectRepository, SpaceSlugs } from "../../domains/projects/index.js";
import type { ProviderCredentialsService } from "../../domains/providers/index.js";
import {
  adoptTurnPayer,
  type ChildRunCoordinator,
  createMcpFrontierLookups,
  type DocumentEvidence,
  type ExternalTurnDelivery,
  errorResult,
  recordStoredResult,
  type SpawnTranscript,
  shownInstructionsLookup,
  spawnCapabilities,
  systemUpdate,
  type ToolExecutor,
  type ToolRegistration,
  type WorkContextReader,
  withTurnPayer,
} from "../../domains/runtime/index.js";
import { chatWrite, loadActiveLineage } from "../../domains/threads/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import {
  folderInstructionsLoader,
  type SpaceInstructionsReader,
} from "../../shared/space-instructions.js";
import type { McpContentBlock } from "./media-blocks.js";
import { renamedSlugNote } from "./space-handles.js";
import type { FlowMcpScope } from "./token.js";
import { agentToolLimit, applyConnectedAppFixedArgs, isReadOnlyMcpCall } from "./tool-list.js";

type ToolCallResult = Awaited<ReturnType<ToolExecutor["executeTool"]>>;
type ToolExecutionContext = Parameters<ToolExecutor["executeTool"]>[1];

function readMcpWorkspaceFingerprint(metadata: Thread["metadata"]): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const connectedApp = (metadata as Record<string, unknown>)[CONNECTED_APP_METADATA_KEY];
  if (!connectedApp || typeof connectedApp !== "object" || Array.isArray(connectedApp)) {
    return undefined;
  }
  const fp = (connectedApp as Record<string, unknown>).lastWorkspaceFingerprint;
  return typeof fp === "string" && fp.length > 0 ? fp : undefined;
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

function resolveCallId(meta?: Record<string, unknown>): string {
  const claudeToolUseId = meta?.["claudecode/toolUseId"];
  return typeof claudeToolUseId === "string" && claudeToolUseId.length > 0
    ? claudeToolUseId
    : randomUUID();
}

export interface McpCallExecutorDeps {
  projects: Pick<ProjectRepository, "findForMember">;
  spaceSlugs: Pick<SpaceSlugs, "resolve">;
  threadRepos: Pick<ThreadRepositories, "threads" | "turns" | "executionReports" | "readSnapshot">;
  blocks: Pick<ThreadRepositories["blocks"], "listByIds" | "listByTurnIds">;
  documentEvidence: DocumentEvidence;
  spaceInstructions: SpaceInstructionsReader;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  toolExecutor: ToolExecutor;
  delivery: ExternalTurnDelivery;
  childRunCoordinator: ChildRunCoordinator;
  providerCredentials: Pick<ProviderCredentialsService, "readActiveRoute">;
  eventSink: EventSink;
  toMcpContentBlock: (
    part: ToolContentPart,
    target: { projectId: ProjectId; threadId: string; userId: UserId },
  ) => Promise<McpContentBlock>;
}

export function createMcpCallExecutor(deps: McpCallExecutorDeps) {
  /**
   * The model's tool output, then at most one `<system_update>`: renamed-slug notes, the changed
   * workspace, folder instructions this call loaded, and what waits for the chat, in that order.
   */
  async function toCallToolResult(
    result: ToolCallResult,
    target: { projectId: ProjectId; threadId: string; userId: UserId },
    updates: { slugNotes?: readonly string[]; workspace?: string; delivered?: string | null } = {},
  ): Promise<CallToolResult> {
    const content = await Promise.all(
      result.content.map((part) => deps.toMcpContentBlock(part, target)),
    );
    const sections = [
      updates.slugNotes?.length ? updates.slugNotes.join("\n") : undefined,
      updates.workspace,
      result.folderInstructions,
      updates.delivered,
    ].filter((section): section is string => Boolean(section));
    if (sections.length > 0) {
      content.push({ type: "text", text: systemUpdate(sections.join("\n\n")) });
    }
    return {
      content,
      isError: result.isError ?? false,
      _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
    };
  }

  function loadFolderInstructions(
    thread: Pick<Thread, "projectId" | "userId" | "draftId">,
    workBinding: ThreadWorkBinding | undefined,
    alreadyShown: Parameters<typeof folderInstructionsLoader>[2],
  ): NonNullable<ToolExecutionContext["folderInstructions"]> {
    return {
      load: folderInstructionsLoader(
        deps.spaceInstructions,
        {
          spaceId: thread.projectId as ProjectId,
          userId: thread.userId as UserId,
          draftId: chatWrite(workBinding ?? thread).draftId,
        },
        alreadyShown,
      ),
    };
  }

  /**
   * A hosted Claude chat branches like an in-app one, and its session starts over on a new branch
   * or after compaction: a file counts as shown when a block on this branch, since the session
   * began, showed it.
   */
  async function hostedSessionBlockIds(scope: FlowMcpScope, thread: Thread): Promise<string[]> {
    const lineage = await loadActiveLineage(deps.threadRepos, thread, scope.turnId);
    const start = lineage.rawPath.findIndex((turn) => turn.id === scope.sessionStartTurnId);
    const turnIds = (start >= 0 ? lineage.rawPath.slice(start) : lineage.rawPath.slice(-1)).map(
      (turn) => turn.id as TurnId,
    );
    return (await deps.blocks.listByTurnIds(turnIds)).map((block) => block.id);
  }

  async function executeRunnerCall(input: {
    scope: FlowMcpScope;
    thread: Thread;
    agentSlug: string | null;
    name: string;
    args: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<CallToolResult> {
    const { scope, thread } = input;
    const callId = resolveCallId(input.meta);
    const correlation = { threadId: scope.threadId, turnId: scope.turnId };
    const result = await deps.toolExecutor.executeTool(
      { id: callId, name: input.name, arguments: input.args },
      {
        threadId: scope.threadId,
        turnId: scope.turnId,
        ...(scope.workBinding ? { workBinding: scope.workBinding } : {}),
        responseIdentity: { modelResponseId: flowMcpResponseId(scope.turnId) },
        commandOwner: { accountId: scope.userId, projectId: scope.projectId },
        agentSlug: input.agentSlug,
        signal: input.signal,
        folderInstructions: loadFolderInstructions(
          thread,
          scope.workBinding,
          shownInstructionsLookup(deps, () => hostedSessionBlockIds(scope, thread), correlation),
        ),
      },
    );
    // The harness stores this call's tool_result under the block id it reads from `_meta`, so
    // the shown files are recorded against the block the session will credit. Only instructions
    // are recorded: the model's document reads stay out of the loop's frontier lookups.
    const instructions = result.evidence?.instructions;
    if (!instructions?.length) return toCallToolResult(result, scope);
    const blockId = (result.blockId ?? randomUUID()) as TurnBlockId;
    await recordStoredResult(
      deps,
      { projectId: scope.projectId, threadId: scope.threadId, turnId: scope.turnId },
      blockId,
      { shown: [], instructions },
    );
    return toCallToolResult({ ...result, blockId }, scope);
  }

  /**
   * A chat-ref argument written across Spaces (`ashen-vale/c3`) becomes its ref when its slug
   * resolves to the calling chat's Space. Any other Space answers without running the tool:
   * messages and history stay in one Space, and an unknown or unreadable one answers as an
   * unknown ref does. Bare refs pass through to the tool's own normalization.
   */
  async function withLocalChatRefs(
    registration: ToolRegistration,
    args: Record<string, unknown>,
    caller: { userId: UserId; thread: Thread },
  ): Promise<
    | { ok: true; args: Record<string, unknown>; renamedSlugNotes: string[] }
    | { ok: false; result: ToolCallResult; renamedSlugNotes: string[] }
  > {
    const next = { ...args };
    const renamedSlugNotes: string[] = [];
    for (const key of registration.mcp?.chatRefArgs ?? []) {
      const value = next[key];
      const handle = typeof value === "string" ? parseChatHandle(value) : null;
      if (!handle) continue;
      const resolved = await deps.spaceSlugs.resolve(handle.slug);
      const slugNote =
        resolved &&
        !resolved.current &&
        resolved.currentSlug &&
        resolved.currentSlug !== handle.slug
          ? renamedSlugNote(
              handle.slug,
              resolved.currentSlug,
              formatChatHandle({ slug: resolved.currentSlug, ref: handle.ref }),
            )
          : null;
      if (resolved?.projectId === caller.thread.projectId) {
        if (slugNote) renamedSlugNotes.push(slugNote);
        next[key] = handle.ref;
        continue;
      }
      const space =
        resolved && (await deps.projects.findForMember(resolved.projectId, caller.userId));
      if (space && slugNote) renamedSlugNotes.push(slugNote);
      const error = space
        ? meridianErrorFromSystem(
            "thread_in_other_space",
            `${handle.ref} is in ${space.name}; messages and history stay in one Space: open that Space and call from its chat.`,
          )
        : meridianErrorFromSystem("thread_not_found", "Thread not found");
      return { ok: false, result: errorResult(randomUUID(), error), renamedSlugNotes };
    }
    return { ok: true, args: next, renamedSlugNotes };
  }

  /**
   * Runs one call on a chat the caller may use. Whether the chat's Agent runs the tool or refuses
   * it, the response carries what waits for the chat: an Events wake tells the client to make any
   * call, and the Agent may not allow the one it picks.
   */
  async function executeConnectedAppCall(input: {
    auth: { userId: UserId; clientLabel: string };
    thread: Thread;
    renamedSlugNote?: string | null;
    agent: { slug: string | null; name: string | undefined; policy: ReadonlySet<string> };
    registration: ToolRegistration;
    name: string;
    strippedArgs: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<CallToolResult> {
    const { auth, thread, name } = input;
    const projectId = thread.projectId as ProjectId;
    const lastFp = readMcpWorkspaceFingerprint(thread.metadata);
    const slugNotes = new Set<string>();
    if (input.renamedSlugNote) slugNotes.add(input.renamedSlugNote);
    // tools/list is fixed per connection, so a chat bound to an Agent can be offered a tool that
    // Agent doesn't use; the call answers with the Agent's limit instead of running. Record the
    // refusal as an external turn so the writer sees it in Flow and the chat appears in the
    // sidebar instead of staying hidden.
    let result: ToolCallResult;
    if (input.agent.policy.has(name)) {
      const localArgs = await withLocalChatRefs(input.registration, input.strippedArgs, {
        userId: auth.userId,
        thread,
      });
      for (const note of localArgs.renamedSlugNotes) slugNotes.add(note);
      result = localArgs.ok
        ? await runTool({ ...input, strippedArgs: localArgs.args })
        : localArgs.result;
    } else {
      const callId = resolveCallId(input.meta);
      const refusal = agentToolLimit(input.agent.name ?? "This Agent", name);
      // Stored as an in-app chat stores an Agent's tool refusal, so Flow shows it the same way.
      const refusedResult: ToolCallResult = {
        toolCallId: callId,
        content: [{ type: "text", text: refusal }],
        isError: true,
        result: {
          error: "permission_denied",
          reason: refusal,
          refusal: { kind: "missing_tool", tool: name },
        },
      };
      const external = await deps.delivery.runExternalTurn({
        threadId: thread.id,
        toolCall: { id: callId, name, arguments: input.strippedArgs },
        metadata: { mcpClientLabel: auth.clientLabel },
        signal: input.signal,
        execute: async () => refusedResult,
      });
      result = external.result;
    }

    const [afterBinding, delivered] = await Promise.all([
      deps.workContext.readBinding(thread.id),
      deps.delivery.deliverToClient(thread.id),
    ]);
    const workspaceChanged =
      name !== "work" &&
      lastFp !== undefined &&
      afterBinding.workspaceFingerprint !== undefined &&
      afterBinding.workspaceFingerprint !== lastFp;
    const workspace = workspaceChanged
      ? (await deps.workContext.renderWorkspace({ threadId: thread.id })).trim()
      : undefined;

    if (afterBinding.workspaceFingerprint && afterBinding.workspaceFingerprint !== lastFp) {
      await deps.threadRepos.threads.setMcpWorkspaceFingerprint(
        thread.id,
        afterBinding.workspaceFingerprint,
      );
    }

    return toCallToolResult(
      result,
      { projectId, threadId: thread.id, userId: auth.userId },
      { slugNotes: [...slugNotes], ...(workspace ? { workspace } : {}), delivered },
    );
  }

  async function runTool(input: {
    auth: { userId: UserId; clientLabel: string };
    thread: Thread;
    agent: { slug: string | null };
    registration: ToolRegistration;
    name: string;
    strippedArgs: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<ToolCallResult> {
    const { auth, thread, registration, name, strippedArgs, meta, signal } = input;
    const agentSlug = input.agent.slug;
    const projectId = thread.projectId as ProjectId;
    const toolArgs = applyConnectedAppFixedArgs(registration, strippedArgs);
    const callId = resolveCallId(meta);

    const executeWithTurn = (
      turnId: TurnId,
      parent?: {
        caller: Thread;
        workBinding?: ThreadWorkBinding;
        transcript: SpawnTranscript;
      },
    ) => {
      const workBinding = parent?.workBinding;
      const { frontiers, shownNames, shownInstructions } = createMcpFrontierLookups(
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
          agentSlug,
          authorLabel: auth.clientLabel,
          frontiers,
          shownNames,
          // Connected-app chats have no branches: anything this chat was shown still counts.
          folderInstructions: loadFolderInstructions(thread, workBinding, shownInstructions),
          writeTargetApplies: "immediate",
          signal,
          // The external turn is the parent turn and its id the execution id: the wake fence
          // accepts it as a live sender while it is pending.
          ...spawnCapabilities({
            coordinator: deps.childRunCoordinator,
            repos: deps.threadRepos,
            toolName: name,
            toolCallId: callId,
            caller: parent?.caller ?? thread,
            parentTurnId: turnId,
            parentExecutionId: turnId,
            ...(workBinding ? { workBinding } : {}),
            ...(parent ? { transcript: parent.transcript } : {}),
            signal,
          }),
        },
      );
    };

    let result: ToolCallResult;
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
      // A child or a woken chat pays as an in-app one would: the writer's own key where set,
      // else Flow credits. Only calls that can start a run pay for the credential lookup.
      const startsRuns =
        registration.capability === "spawn" || registration.capability === "thread_message";
      const metadata = { mcpClientLabel: auth.clientLabel };
      const external = await deps.delivery.runExternalTurn({
        threadId: thread.id,
        toolCall: { id: callId, name, arguments: toolArgs },
        metadata: startsRuns
          ? withTurnPayer(metadata, await adoptTurnPayer(deps, auth.userId))
          : metadata,
        signal,
        execute: ({ thread: liveThread, turn, transcript }) =>
          executeWithTurn(turn.id, {
            caller: liveThread,
            ...(turn.workId ? { workBinding: { workId: turn.workId, draftId: turn.draftId } } : {}),
            transcript,
          }),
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

    return result;
  }

  return { executeRunnerCall, executeConnectedAppCall };
}
