import { randomUUID } from "node:crypto";
import type { ProjectId, TurnBlockId, TurnId, UserId } from "@meridian/contracts/runtime";
import type { Thread, ThreadWorkBinding, ToolContentPart } from "@meridian/contracts/threads";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { EventSink } from "../../domains/observability/index.js";
import type { ProviderCredentialsService } from "../../domains/providers/index.js";
import {
  adoptTurnPayer,
  type ChildRunCoordinator,
  createMcpFrontierLookups,
  type DocumentEvidence,
  type ExternalTurnDelivery,
  recordStoredResult,
  type SpawnTranscript,
  spawnCapabilities,
  systemUpdate,
  type ToolExecutor,
  type ToolRegistration,
  type WorkContextReader,
  withTurnPayer,
} from "../../domains/runtime/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import type { McpContentBlock } from "./media-blocks.js";
import { localThreadRef } from "./space-handles.js";
import type { FlowMcpScope } from "./token.js";
import { applyConnectedAppFixedArgs, isReadOnlyMcpCall } from "./tool-list.js";

function readMcpWorkspaceFingerprint(metadata: Thread["metadata"]): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const connectedApp = (metadata as Record<string, unknown>).connectedApp;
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

function withLocalChatRefs(
  registration: ToolRegistration,
  args: Record<string, unknown>,
  projectId: string,
): Record<string, unknown> {
  const keys = registration.mcp?.chatRefArgs ?? [];
  if (keys.length === 0) return args;
  const next = { ...args };
  for (const key of keys) {
    const value = next[key];
    if (typeof value === "string") next[key] = localThreadRef(value, projectId);
  }
  return next;
}

export interface McpCallExecutorDeps {
  threadRepos: Pick<ThreadRepositories, "threads" | "turns" | "executionReports" | "readSnapshot">;
  blocks: Pick<ThreadRepositories["blocks"], "listByIds">;
  documentEvidence: DocumentEvidence;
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
  async function executeRunnerCall(input: {
    scope: FlowMcpScope;
    agentSlug: string | null;
    name: string;
    args: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<CallToolResult> {
    const callId = resolveCallId(input.meta);
    const result = await deps.toolExecutor.executeTool(
      { id: callId, name: input.name, arguments: input.args },
      {
        threadId: input.scope.threadId,
        turnId: input.scope.turnId,
        ...(input.scope.workBinding ? { workBinding: input.scope.workBinding } : {}),
        responseIdentity: { modelResponseId: flowMcpResponseId(input.scope.turnId) },
        commandOwner: { accountId: input.scope.userId, projectId: input.scope.projectId },
        agentSlug: input.agentSlug,
        signal: input.signal,
      },
    );
    return {
      content: await Promise.all(
        result.content.map((part) => deps.toMcpContentBlock(part, input.scope)),
      ),
      isError: result.isError ?? false,
      _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
    };
  }

  async function executeConnectedAppCall(input: {
    auth: { userId: UserId; clientLabel: string };
    thread: Thread;
    agentSlug: string | null;
    registration: ToolRegistration;
    name: string;
    strippedArgs: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<CallToolResult> {
    const { auth, thread, agentSlug, registration, name, strippedArgs, meta, signal } = input;
    const projectId = thread.projectId as ProjectId;
    const toolArgs = applyConnectedAppFixedArgs(
      registration,
      withLocalChatRefs(registration, strippedArgs, projectId),
    );
    const lastFp = readMcpWorkspaceFingerprint(thread.metadata);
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
          agentSlug,
          authorLabel: auth.clientLabel,
          frontiers,
          shownNames,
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

    const [afterBinding, delivered] = await Promise.all([
      deps.workContext.readBinding(thread.id),
      deps.delivery.deliverToClient(thread.id),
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
    if (delivered) updateSections.push(delivered);

    const content = await Promise.all(
      result.content.map((part) =>
        deps.toMcpContentBlock(part, { projectId, threadId: thread.id, userId: auth.userId }),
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

    return {
      content,
      isError: result.isError ?? false,
      _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
    };
  }

  return { executeRunnerCall, executeConnectedAppCall };
}
