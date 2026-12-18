import { randomUUID } from "node:crypto";
import type { ProjectId, TurnBlockId, TurnId, UserId } from "@meridian/contracts/runtime";
import type { Thread, ThreadWorkBinding, ToolContentPart } from "@meridian/contracts/threads";
import type { CallToolResult } from "@modelcontextprotocol/server";
import type { NoticePort } from "../../domains/notices/index.js";
import type { EventSink } from "../../domains/observability/index.js";
import {
  createMcpFrontierLookups,
  type DocumentEvidence,
  type ExternalTurnDelivery,
  formatNotices,
  recordStoredResult,
  systemUpdate,
  type ToolExecutor,
  type ToolRegistration,
  type WorkContextReader,
} from "../../domains/runtime/index.js";
import type { ThreadRepositories } from "../../domains/threads/ports/index.js";
import { flowMcpResponseId } from "../../shared/model-edit-ids.js";
import type { McpContentBlock } from "./media-blocks.js";
import type { FlowMcpScope } from "./token.js";
import { applyAccountFixedArgs, isReadOnlyMcpCall } from "./tool-list.js";

function readMcpWorkspaceFingerprint(metadata: Thread["metadata"]): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const mcpChangeLog = (metadata as Record<string, unknown>).mcpChangeLog;
  if (!mcpChangeLog || typeof mcpChangeLog !== "object" || Array.isArray(mcpChangeLog)) {
    return undefined;
  }
  const fp = (mcpChangeLog as Record<string, unknown>).lastWorkspaceFingerprint;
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
  threadRepos: Pick<ThreadRepositories, "threads">;
  blocks: Pick<ThreadRepositories["blocks"], "listByIds">;
  documentEvidence: DocumentEvidence;
  workContext: Pick<WorkContextReader, "readBinding" | "renderWorkspace">;
  notices: Pick<NoticePort, "peek" | "consume">;
  toolExecutor: ToolExecutor;
  delivery: ExternalTurnDelivery;
  eventSink: EventSink;
  toMcpContentBlock: (
    part: ToolContentPart,
    target: { projectId: ProjectId; threadId: string; userId: UserId },
  ) => Promise<McpContentBlock>;
}

export function createMcpCallExecutor(deps: McpCallExecutorDeps) {
  async function executeHostedCall(input: {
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

  async function executeAccountCall(input: {
    auth: { userId: UserId; clientLabel: string };
    thread: Thread;
    registration: ToolRegistration;
    name: string;
    strippedArgs: Record<string, unknown>;
    meta?: Record<string, unknown>;
    signal: AbortSignal;
  }): Promise<CallToolResult> {
    const { auth, thread, registration, name, strippedArgs, meta, signal } = input;
    const toolArgs = applyAccountFixedArgs(registration, strippedArgs);
    const projectId = thread.projectId as ProjectId;
    const lastFp = readMcpWorkspaceFingerprint(thread.metadata);
    const callId = resolveCallId(meta);

    const executeWithTurn = (turnId: TurnId, workBinding?: ThreadWorkBinding) => {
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
          signal,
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
        signal,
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
    if (pendingNotices.length > 0) {
      await deps.notices.consume(pendingNotices.map((notice) => notice.id));
    }

    return {
      content,
      isError: result.isError ?? false,
      _meta: { "meridian.flow/toolResult": formatToolResultMeta(result) },
    };
  }

  return { executeHostedCall, executeAccountCall };
}
