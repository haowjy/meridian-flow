import type { ReplyMutations } from "@meridian/agent-edit/integration";
import type { ProjectId, TurnBlockId, UserId } from "@meridian/contracts";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { ReturnResultCapture } from "@meridian/contracts/spawn";
import type {
  Block,
  CurrentToolCall,
  OrchestratorEvent,
  QuestionAskPayload,
  Thread,
  ThreadWorkBinding,
  Turn,
} from "@meridian/contracts/threads";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import {
  formatFolderInstructionsSection,
  type SpaceInstructionsReader,
} from "../../../../shared/space-instructions.js";
import { testHook } from "../../../../shared/test-hooks.js";
import { emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import type { ThreadRepositories } from "../../../threads/index.js";
import { chatWrite, readThreadActivity } from "../../../threads/index.js";
import type { AskRequestOutcome, AskService } from "../../asks/ask-service.js";
import { appendSubagentActivityForToolChangeBestEffort } from "../../spawn/activity-event.js";
import type { ChildRunCoordinator, ChildRunRequest } from "../../spawn/child-run-coordinator.js";
import { readModelThreadReport } from "../../spawn/model-thread-report.js";
import { persistReturnResult, type SpawnTranscript } from "../../spawn/spawn-transcript.js";
import type {
  SpawnToolArgs,
  ThreadMessageArgs,
  ThreadReportArgs,
  ToolCallInput,
  ToolExecutionContext,
  ToolExecutor,
} from "../../tools/index.js";
import type { RunLoopDelivery } from "../delivery/runtime-delivery.js";
import {
  type CreditedBlocks,
  type FrontierRecordingDeps,
  frontierLookup,
  frontierLookupMany,
  loopCreditedBlockIds,
  recordStoredResult,
  shownInstructionsLookup,
  shownLookup,
  shownNamesLookup,
} from "../lifecycle/frontier-recording.js";
import type { PersistenceDeps } from "../persistence.js";
import type { Lease, RunClaim } from "../ports.js";
import { systemUpdate } from "../system-update.js";
import { createDeltaJournal } from "./delta-journal.js";
import { persistToolResult } from "./request-settlement.js";
import { toJsonValue } from "./streaming.js";

export interface ToolDispatchDeps extends FrontierRecordingDeps {
  toolExecutor: ToolExecutor;
  childRunCoordinator: ChildRunCoordinator;
  persistenceDeps: PersistenceDeps;
  delivery: Pick<RunLoopDelivery, "storeUnderLease">;
  executionReports: ThreadRepositories["executionReports"];
  readSnapshot: ThreadRepositories["readSnapshot"];
  runClaim: Pick<RunClaim, "readMany" | "setCurrentTool">;
  askRequests: Pick<AskService, "request">;
  spaceInstructions?: SpaceInstructionsReader;
}

export interface ToolDispatchContext extends Pick<ToolExecutionContext, "modelRoute"> {
  held: NonNullable<ToolExecutionContext["held"]>;
  workBinding?: ThreadWorkBinding;
  continuesInRun?: boolean;
  thread: Thread;
  lease: Lease;
  agentSlug: string | null;
  responseId: string;
  threadId: ThreadId;
  currentTurn: Turn;
  signal?: AbortSignal;
  allBlocks: Block[];
  blockSeqRef: { value: number };
  allTurns: Turn[];
  planningBlockIds: readonly string[];
  replyMutations: ReplyMutations;
  credited: CreditedBlocks;
  model?: ModelInfo;
}

export type CompletedToolOutcome = {
  kind: "completed";
  block: Block;
  metadata?: Record<string, unknown>;
  end?: { cause: "success" };
};

export type ToolDispatchOutcome = CompletedToolOutcome | { kind: "deferred"; askId: string };

export type ToolDispatchResult = ToolDispatchOutcome | { kind: "cancelled" };

export type BatchDisposition =
  | { kind: "continue" }
  | { kind: "end"; cause: "success" }
  | { kind: "end"; cause: "asked"; askId: string };

export function reduceToolBatch(outcomes: readonly ToolDispatchOutcome[]): BatchDisposition {
  let disposition: BatchDisposition = { kind: "continue" };
  for (const outcome of outcomes) {
    if (outcome.kind === "deferred") {
      if (disposition.kind === "end") {
        if (disposition.cause === "asked" && disposition.askId === outcome.askId) continue;
        throw new Error("Only one batch-ending tool call is allowed");
      }
      disposition = { kind: "end", cause: "asked", askId: outcome.askId };
      continue;
    }
    if (!outcome.end) continue;
    if (disposition.kind === "end") throw new Error("Only one batch-ending tool call is allowed");
    disposition = { kind: "end", cause: outcome.end.cause };
  }
  return disposition;
}

export async function dispatchToolCall(
  deps: ToolDispatchDeps,
  requested: ToolCallInput,
  ctx: ToolDispatchContext,
  builtin?: ToolCallInput,
): Promise<ToolDispatchResult> {
  const call = builtin ?? requested;
  await deps.persistenceDeps.eventWriter.appendEvents(ctx.threadId, [
    {
      type: "tool.executing",
      toolCallId: call.id,
      name: requested.name,
      ...(builtin ? { deferredTool: builtin.name } : {}),
    },
  ]);
  if (ctx.signal?.aborted) {
    return { kind: "cancelled" };
  }

  if (ctx.thread.kind === "subagent") {
    const currentTool: CurrentToolCall = {
      toolCallId: call.id,
      toolName: call.name,
      input: toJsonValue(call.arguments),
    };
    await appendSubagentActivityForToolChangeBestEffort({
      recordCurrentTool: () => deps.runClaim.setCurrentTool(ctx.lease, currentTool),
      currentTool,
      eventWriter: deps.persistenceDeps.eventWriter,
      readActivity: (threadId) =>
        readThreadActivity(
          {
            threads: deps.persistenceDeps.repos.threads,
            statusReader: deps.runClaim,
            executionReports: deps.executionReports,
          },
          threadId,
        ),
      parentThreadId: ctx.thread.parentThreadId as ThreadId,
      childThreadId: ctx.thread.id,
      eventSink: deps.eventSink,
    });
  }

  const outputJournal = createDeltaJournal({
    threadId: ctx.threadId,
    appendEvents: (threadId, events) =>
      deps.persistenceDeps.eventWriter.appendEvents(threadId, events),
    eventSink: deps.eventSink,
    scope: "tool_call",
  });
  let outputDropped = false;
  const dropOutput = (reason: "budget_full" | "write_failed", failure?: { cause: unknown }) => {
    if (outputDropped) return;
    outputDropped = true;
    outputJournal.seal();
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "runtime.orchestrator",
      name: "tool_output_delta.dropped",
      correlation: {
        threadId: ctx.threadId,
        turnId: ctx.currentTurn.id,
        runId: ctx.currentTurn.id,
        toolName: call.name,
      },
      payload: {
        threadId: ctx.threadId,
        turnId: ctx.currentTurn.id,
        reason,
        ...(failure ? unknownToEventPayload(failure.cause) : {}),
      },
    });
  };
  const drainOutput = async () => {
    try {
      await outputJournal.flush();
    } catch (cause) {
      dropOutput("write_failed", { cause });
    }
  };
  const emitOutputDelta = (
    toolCallId: string,
    chunk: { stream: "stdout" | "stderr"; text: string },
  ) => {
    const event: OrchestratorEvent = {
      type: "tool.output_delta",
      toolCallId,
      stream: chunk.stream,
      text: chunk.text,
    };
    const admission = outputJournal.tryPush(event);
    if (admission.status === "full") {
      dropOutput("budget_full");
    } else if (admission.status === "failed") {
      dropOutput("write_failed", admission);
    }
  };

  let connectionCalls: Promise<unknown> = Promise.resolve();
  const emitConnectionCall = (
    toolCallId: string,
    event: Omit<
      Extract<OrchestratorEvent, { type: "tool.connection_call" }>,
      "type" | "toolCallId"
    >,
  ) => {
    connectionCalls = connectionCalls.then(() =>
      deps.persistenceDeps.eventWriter
        .appendEvents(ctx.threadId, [{ type: "tool.connection_call", toolCallId, ...event }])
        .catch((cause: unknown) =>
          emitEvent(deps.eventSink, {
            level: "warn",
            source: "runtime.orchestrator",
            name: "tool_connection_call.append_failed",
            correlation: { threadId: ctx.threadId, turnId: ctx.currentTurn.id },
            payload: unknownToEventPayload(cause),
          }),
        ),
    );
  };

  const transcript: SpawnTranscript = {
    persistence: deps.persistenceDeps,
    threadId: ctx.threadId,
    turnId: ctx.currentTurn.id,
    blockSeqRef: ctx.blockSeqRef,
    allBlocks: ctx.allBlocks,
    store: (persist) => deps.delivery.storeUnderLease(ctx.lease, persist),
  };

  const spawn =
    call.name === "spawn"
      ? async (spawnInput: SpawnToolArgs) => {
          await drainOutput();
          const request: ChildRunRequest = {
            kind: "spawn",
            parentThread: ctx.thread,
            parentWorkId: ctx.workBinding?.workId,
            workBinding: ctx.workBinding,
            parentTurnId: ctx.currentTurn.id,
            parentExecutionId: ctx.lease.executionId,
            agentSlug: spawnInput.agent,
            prompt: spawnInput.prompt,
            from: spawnInput.from,
            name: spawnInput.name,
            draft: spawnInput.draft,
            ...(spawnInput.append_system_prompt !== undefined
              ? { appendSystemPrompt: spawnInput.append_system_prompt }
              : {}),
            ...(spawnInput.overrides !== undefined ? { overrides: spawnInput.overrides } : {}),
            reportCorrelation: {
              callerThreadId: ctx.thread.id,
              callerTurnId: ctx.currentTurn.id,
              toolCallId: call.id,
              cardBlockId: null,
              origin: "spawn",
              deliveryMode: spawnInput.mode === "background" ? "background_notification" : "direct",
            },
            signal: ctx.signal,
          };
          return deps.childRunCoordinator.runChild(request, {
            mode: spawnInput.mode,
            transcript,
          });
        }
      : undefined;

  const threadMessage =
    call.name === "thread_message"
      ? async (messageInput: ThreadMessageArgs) => {
          if (messageInput.mode === "foreground") await drainOutput();
          const request: ChildRunRequest = {
            kind: "message",
            parentThread: ctx.thread,
            parentTurnId: ctx.currentTurn.id,
            parentExecutionId: ctx.lease.executionId,
            ref: messageInput.ref,
            prompt: messageInput.message,
            toolCallId: call.id,
            ...(messageInput.mode === "foreground"
              ? {
                  reportCorrelation: {
                    callerThreadId: ctx.thread.id,
                    callerTurnId: ctx.currentTurn.id,
                    toolCallId: call.id,
                    cardBlockId: null,
                    origin: "message" as const,
                    deliveryMode: "direct" as const,
                  },
                }
              : {}),
            signal: ctx.signal,
          };
          return deps.childRunCoordinator.runChild(request, {
            mode: messageInput.mode,
            ...(messageInput.mode === "foreground" ? { transcript } : {}),
          });
        }
      : undefined;

  const threadReport =
    call.name === "thread_report"
      ? (reportInput: ThreadReportArgs) =>
          readModelThreadReport({
            callerThreadId: ctx.thread.id as never,
            ref: reportInput.ref,
            repos: {
              threads: deps.persistenceDeps.repos.threads,
              turns: deps.persistenceDeps.repos.turns,
              executionReports: deps.executionReports,
              readSnapshot: deps.readSnapshot,
            },
          })
      : undefined;

  let deferredAskId: string | null = null;
  let cancelledAsk = false;
  const request = async (payload: QuestionAskPayload): Promise<AskRequestOutcome> => {
    const outcome = await deps.askRequests.request({
      lease: ctx.lease,
      askingTurnId: ctx.currentTurn.id,
      toolCallId: call.id,
      payload,
    });
    if (outcome.kind === "cancelled") {
      cancelledAsk = true;
    } else {
      deferredAskId = outcome.askId;
    }
    return outcome;
  };

  let returnResultCapture: ReturnResultCapture | undefined;
  const returnResult = async (capture: ReturnResultCapture) => {
    if (ctx.thread.kind !== "subagent") {
      return { ok: false as const, message: "return_result is not available on this run." };
    }
    returnResultCapture = capture;
    return { ok: true as const };
  };

  const correlation = { threadId: ctx.threadId, turnId: ctx.currentTurn.id };
  const execResult = await deps.toolExecutor.executeTool(
    {
      id: call.id,
      name: call.name,
      arguments: call.arguments,
      ...(call.argumentsParseError ? { argumentsParseError: call.argumentsParseError } : {}),
    },
    {
      threadId: ctx.threadId,
      turnId: ctx.currentTurn.id,
      responseIdentity: { modelResponseId: ctx.responseId },
      held: ctx.held,
      modelRoute: ctx.modelRoute,
      workBinding: ctx.workBinding,
      ...(ctx.continuesInRun ? { continuesInRun: true } : {}),
      commandOwner: {
        accountId: ctx.thread.userId as UserId,
        projectId: ctx.thread.projectId as ProjectId,
      },
      agentSlug: ctx.agentSlug,
      signal: ctx.signal,
      ...(ctx.model ? { model: ctx.model } : {}),
      emitOutputDelta,
      emitConnectionCall,
      spawn,
      threadMessage,
      threadReport,
      returnResult,
      request,
      frontiers: {
        recording: frontierLookup(deps, () => ctx.credited.ids(), correlation),
        recordingMany: frontierLookupMany(deps, () => ctx.credited.ids(), correlation),
        planning: frontierLookup(deps, () => ctx.planningBlockIds, correlation),
        planningShown: shownLookup(
          deps,
          () => ctx.planningBlockIds as TurnBlockId[],
          () => ctx.allBlocks,
          correlation,
        ),
        reply: ctx.replyMutations,
      },
      shownNames: shownNamesLookup(deps, () => ctx.credited.ids(), correlation),
      ...(deps.spaceInstructions
        ? {
            folderInstructions: {
              load: async (targets) => {
                const spaceInstructions = deps.spaceInstructions;
                if (!spaceInstructions) return { seenIds: [] };
                const alreadyShown = shownInstructionsLookup(
                  deps,
                  () => loopCreditedBlockIds(ctx.allTurns, ctx.allBlocks, ctx.credited.ids()),
                  correlation,
                );
                const loaded = await spaceInstructions.readForTargets({
                  spaceId: ctx.thread.projectId as ProjectId,
                  userId: ctx.thread.userId as UserId,
                  draftId: chatWrite(ctx.workBinding ?? ctx.thread).draftId,
                  targets,
                  alreadyShown,
                });
                return {
                  ...(loaded.instructions.length > 0
                    ? { section: formatFolderInstructionsSection(loaded.instructions) }
                    : {}),
                  seenIds: loaded.seenIds,
                };
              },
            },
          }
        : {}),
    },
  );
  outputJournal.seal();
  await drainOutput();
  await connectionCalls;
  if (cancelledAsk || (ctx.signal?.aborted && !execResult.blockId)) {
    return { kind: "cancelled" };
  }

  if (deferredAskId) return { kind: "deferred", askId: deferredAskId };

  if (execResult.returnResult) {
    const returned = execResult.returnResult;
    const settled = await deps.delivery.storeUnderLease(ctx.lease, () =>
      persistReturnResult(transcript, {
        toolCallId: execResult.toolCallId,
        outcome: returned,
        capture: returnResultCapture,
        executionReports: deps.executionReports,
      }),
    );
    return {
      kind: "completed",
      block: settled.block,
      ...(settled.endsBatch ? { end: { cause: "success" as const } } : {}),
    };
  }
  const persistedContent = execResult.folderInstructions
    ? [
        ...execResult.content,
        { type: "text" as const, text: systemUpdate(execResult.folderInstructions) },
      ]
    : execResult.content;
  const persistedIsError = execResult.isError;
  const persistedMetadata = execResult.metadata;
  const persistedResult = execResult.result;

  await testHook("block.beforeStore");
  const persistedToolResult = await persistToolResult({
    deps: deps.persistenceDeps,
    delivery: deps.delivery,
    lease: ctx.lease,
    threadId: ctx.threadId,
    turnId: ctx.currentTurn.id,
    sequence: ctx.blockSeqRef.value,
    ...(execResult.blockId ? { blockId: execResult.blockId } : {}),
    toolCallId: execResult.toolCallId,
    content: persistedContent,
    result: persistedResult,
    isError: persistedIsError,
    metadata: persistedMetadata,
    afterEvents: () => testHook("block.duringStore"),
  });
  ctx.blockSeqRef.value = persistedToolResult.nextSequence;
  await testHook("block.afterStore");
  if (execResult.evidence)
    await recordStoredResult(
      deps,
      {
        projectId: ctx.thread.projectId as ProjectId,
        threadId: ctx.threadId,
        turnId: ctx.currentTurn.id,
      },
      persistedToolResult.block.id as TurnBlockId,
      execResult.evidence,
    );
  ctx.allBlocks.push(persistedToolResult.block);
  ctx.credited.add(persistedToolResult.block.id);

  const resultBlock = persistedToolResult.block;
  const resultMetadata = execResult.metadata;
  return {
    kind: "completed",
    block: resultBlock,
    ...(resultMetadata
      ? {
          metadata: {
            ...resultMetadata,
          },
        }
      : {}),
  };
}
