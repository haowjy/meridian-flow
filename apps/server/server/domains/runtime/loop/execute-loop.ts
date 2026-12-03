import { createReplyMutations } from "@meridian/agent-edit/integration";
import { meridianErrorFromGateway } from "@meridian/contracts/errors";
import type { ProjectId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, Thread, Turn } from "@meridian/contracts/threads";
import type { ThreadWorkBinding } from "@meridian/contracts/works";
import type { GenerateRequest, GenerateResult } from "@meridian-flow/runtime/gateway";
import { emitEvent, unknownToEventPayload } from "../../observability/index.js";
import { readThreadActivity, ThreadConversationContextError } from "../../threads/index.js";
import { creditsExhaustedError, type ModelCall } from "../model-call.js";
import { MediaResolutionError } from "../ports/media-resolver.js";
import { appendSubagentActivityForToolChangeBestEffort } from "../spawn/activity-event.js";
import { admitRun } from "../spawn/run-admission.js";
import { deferredBuiltinCall } from "../tools/mcp-tools.js";
import { emitWrongCall } from "../tools/wrong-call.js";
import { prepareAdoptedWriterTurn, prepareBoundaryRequest } from "./boundary-preparation.js";
import type { CompactionDecision } from "./compaction/decision.js";
import { hasUncompactedCompactionNotes } from "./compaction/notes-step.js";
import {
  CompactionCancelledError,
  executeCompaction,
  recordCompactionSummary,
} from "./compaction-phase.js";
import { failCompactionSuccessor } from "./compaction-successor.js";
import {
  type AdoptedBatch,
  type DeliveryBoundary,
  LostRunError,
} from "./delivery/runtime-delivery.js";
import { createDeltaJournal } from "./delta-journal.js";
import type { TerminalCause } from "./execution-finalizer.js";
import { CreditedBlocks } from "./frontier-recording.js";
import type { drainInbox } from "./inbox-context.js";
import { currentTurnKind, readCompactionTrigger } from "./local-turn.js";
import { requestCarriesMediaLink } from "./media-link-window.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import {
  hasPartialToolActivityTarget,
  parsePartialToolActivityInput,
  showsPartialToolActivityBeforeTarget,
} from "./partial-tool-activity.js";
import { toolPolicyDenial } from "./permissions/index.js";
import type { ThreadPhase } from "./ports.js";
import {
  createPrefixCacheStateService,
  linkWindowSeconds,
  type PrefixCacheState,
} from "./prefix-cache-state.js";
import { recordReferenceEvidence } from "./reference-context.js";
import {
  persistModelResponse,
  persistToolOutcome,
  settleCancelledResponse,
} from "./request-settlement.js";
import { errorTerminal, RequestPreparationError } from "./run-failure.js";
import type { RunLoopInput } from "./run-turn-port.js";
import { settleSummaryResponses } from "./settle-summary-responses.js";
import { mapStreamEvent } from "./streaming.js";
import { resolvedEffort } from "./thread-setup.js";
import { dispatchToolCall, reduceToolBatch, type ToolDispatchOutcome } from "./tool-dispatch.js";
import type { AssembledNextTurnContext } from "./turn-context-assembly.js";

type BuiltGenerateRequest = {
  workBinding?: ThreadWorkBinding;
  request: GenerateRequest;
  agentSlug: string | null;
  thread: Thread;
  resolvedModel: AssembledNextTurnContext["resolvedModel"];
  agentContext: AssembledNextTurnContext["agentContext"];
  held: AssembledNextTurnContext["held"];
};

function buildGenerateRequestFromAssembled(input: {
  assembled: AssembledNextTurnContext;
  runInput: RunLoopInput;
}): BuiltGenerateRequest {
  const { assembled } = input;
  return {
    thread: assembled.thread,
    workBinding: assembled.workBinding,
    agentSlug: assembled.agentSlug,
    resolvedModel: assembled.resolvedModel,
    agentContext: assembled.agentContext,
    held: assembled.held,
    request: {
      ...assembled.generateRequest,
      signal: input.runInput.signal,
    },
  };
}

export async function executeLoop({
  deps,
  input,
  thread,
  reservedTurn,
  initialTurns,
  inheritedBlocks,
  initialContext,
  initialCompaction,
  initialExecutionAdmitted,
  carriedReservedFor: initialCarriedReservedFor,
}: {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  reservedTurn: Turn;
  initialTurns: Turn[];
  inheritedBlocks: Block[];
  initialContext: AssembledNextTurnContext | undefined;
  initialCompaction: CompactionDecision;
  initialExecutionAdmitted: boolean;
  carriedReservedFor: readonly string[];
}): Promise<Turn> {
  const { repos, eventWriter } = deps;
  const eventSink = deps.eventSink;
  const { prefixCacheStateFor } = createPrefixCacheStateService({ repos });

  async function publishPhase(phase: ThreadPhase): Promise<void> {
    const lease = input.lease;
    try {
      await deps.runClaim.publish(lease, phase);
    } catch (error) {
      emitEvent(eventSink, {
        level: "warn",
        source: "runtime.run-lease",
        name: "lease.publish_failed",
        correlation: { threadId: input.threadId, runId: lease.executionId },
        payload: unknownToEventPayload(error),
      });
    }
  }

  let currentTurn: Turn = reservedTurn;
  let carriedReservedFor = initialCarriedReservedFor;
  const requestedReplyTurnId = "replyTurnId" in input ? input.replyTurnId : undefined;
  let preferredSuccessorTurnId =
    requestedReplyTurnId && reservedTurn.id !== requestedReplyTurnId
      ? requestedReplyTurnId
      : undefined;
  let preparedContext: AssembledNextTurnContext | undefined = initialContext;
  let activeAgentContext = initialContext?.agentContext;
  let pendingSummaryResponses: import("../ports/conversation-summarizer.js").SummaryResponse[] = [];
  let pendingSummary:
    | {
        kind: "compaction";
        turnId: TurnId;
        summarizer: import("../ports/conversation-summarizer.js").SummaryOutcome["summarizer"];
      }
    | undefined;

  async function settlePendingSummary(rows = pendingSummaryResponses) {
    if (pendingSummary) {
      const turn = await repos.turns.findById(pendingSummary.turnId);
      if (!turn) throw new Error("Summary placeholder disappeared");
      await recordCompactionSummary(deps, turn, pendingSummary.summarizer);
    }
    await settleSummaryResponses({ deps, threadId: thread.id, rows });
  }
  const allTurns: Turn[] = [...initialTurns, reservedTurn];
  const credited = new CreditedBlocks(initialContext?.creditedBlockIds);
  const requestTurnIds = new Set(allTurns.map((turn) => turn.id));
  const allBlocks: Block[] = [
    ...inheritedBlocks,
    ...(await repos.blocks.listByThread(input.threadId)).filter((block) =>
      requestTurnIds.has(block.turnId),
    ),
  ];
  let queuedDrain: Awaited<ReturnType<typeof drainInbox>> | undefined = {
    turns: [],
    blocks: [],
    events: [],
    ackIds: (await deps.delivery.readPendingProjection(input.threadId)).run?.messageIds ?? [],
  };
  let executionSelector: TurnId | null = initialExecutionAdmitted ? reservedTurn.id : null;
  let terminalControl = false;
  let yieldRequested = false;
  let continuingTask = false;
  let iteration = 0;
  let pendingCompletion: { cause: TerminalCause; compactIfWarned: boolean } | undefined;
  let compactionOverflow = false;
  let retriedContextOverflow = false;

  function boundaryInput(
    overflow = false,
    inRunContinuation = false,
    completingReply = false,
  ): DeliveryBoundary {
    return {
      lease: input.lease,
      currentTurn: currentTurn,
      ...(preferredSuccessorTurnId ? { preferredSuccessorTurnId } : {}),
      ...(carriedReservedFor.length > 0
        ? { carriedReservedForUserTurnIds: carriedReservedFor }
        : {}),
      current: { kind: "assistant" },
      continueTask:
        !completingReply &&
        (continuingTask || currentTurn.role === "assistant" || !!preferredSuccessorTurnId),
      admit: async (turn, adopted) => {
        if (
          thread.kind === "subagent" &&
          (!executionSelector ||
            !(await deps.repos.executionReports.findByExecution(thread.id, executionSelector)))
        ) {
          await admitRun(deps.repos, {
            thread,
            executionTurnId: turn.id,
            adopted,
            continuation: null,
            executionReport: input.executionReport,
          });
          return true;
        }
        return false;
      },
      signal: input.signal,
      knownTurnIds: new Set(allTurns.map((turn) => turn.id)),
      expectedLeafTurnId: allTurns.at(-1)?.id ?? null,
      recordEvidence: (turnId, evidence) =>
        recordReferenceEvidence(
          deps,
          { projectId: thread.projectId as ProjectId, threadId: input.threadId, turnId },
          evidence,
        ),
      prepareAdoptedTurn: (turn, blocks) =>
        prepareAdoptedWriterTurn({
          deps,
          thread,
          threadId: input.threadId,
          assistantTurnId: currentTurn.id,
          turn,
          blocks,
          existingTurns: allTurns,
          creditedIds: () => [...credited.ids(), ...blocks.map((block) => block.id)],
          signal: input.signal,
        }),
      prepareNextContext: async (drain, _current, selection) => {
        if (!overflow && preparedContext && drain.turns.length === 0 && drain.blocks.length === 0) {
          return { events: [], turns: [], blocks: [], requiresSplit: false };
        }
        const latestUserTurn =
          [...drain.turns].reverse().find((turn) => turn.role === "user") ??
          [...allTurns].reverse().find((turn) => turn.role === "user");
        const prepared = await prepareBoundaryRequest({
          deps,
          thread,
          threadId: input.threadId,
          referenceTurnId: latestUserTurn?.id ?? currentTurn.id,
          currentTurnId: currentTurn.id,
          turns: completingReply
            ? allTurns.map((turn) =>
                turn.id === currentTurn.id ? { ...turn, status: "complete" as const } : turn,
              )
            : allTurns,
          blocks: allBlocks,
          drain,
          baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
          readReferences: false,
          inRunContinuation,
          agentContext: drain.events.length === 0 ? activeAgentContext : undefined,
          signal: input.signal,
          ...(overflow ? { compactionOverflow: true } : {}),
          outstanding: selection.outstanding,
        });
        return {
          events: prepared.events,
          turns: prepared.turns,
          blocks: prepared.blocks,
          requiresSplit: prepared.events.length > 0,
          compaction: prepared.compaction,
          context: prepared.assembled,
        };
      },
    };
  }
  async function acceptBoundary(
    result: AdoptedBatch<unknown>,
    completingReply = false,
  ): Promise<Awaited<ReturnType<typeof drainInbox>>> {
    if (result.split && result.next.id === preferredSuccessorTurnId)
      preferredSuccessorTurnId = undefined;
    if (result.completed) {
      const index = allTurns.findIndex((turn) => turn.id === result.completed?.id);
      allTurns[index] = result.completed;
    }
    if (
      result.split &&
      result.drain.turns.some(
        (turn) =>
          result.drain.ackIds.includes(turn.id) &&
          !allTurns.some((existing) => existing.id === turn.id),
      )
    )
      retriedContextOverflow = false;
    if (result.executionSelector) executionSelector = result.executionSelector;
    allTurns.push(...result.drain.turns);
    for (const block of [...(result.completedBlocks ?? []), ...result.drain.blocks]) {
      credited.add(block.id);
      const index = allBlocks.findIndex((existing) => existing.id === block.id);
      if (index < 0) allBlocks.push(block);
      else allBlocks[index] = block;
    }
    if (result.terminal) {
      currentTurn = result.next;
      terminalControl = true;
      if (result.preparationFailure !== undefined)
        emitEvent(eventSink, {
          level: "error",
          source: "runtime.orchestrator",
          name: "execution.failed",
          correlation: { threadId: input.threadId, turnId: result.next.id },
          payload: unknownToEventPayload(result.preparationFailure),
        });
      return result.drain;
    }
    if (result.yielded) {
      yieldRequested = true;
      return result.drain;
    }
    if (result.compaction && currentTurn.role === "assistant" && !completingReply)
      continuingTask = true;
    if (result.split) {
      const next = result.next;
      allTurns.push(next);
      currentTurn = next;
      if (next.role === "assistant") {
        carriedReservedFor = [];
        continuingTask = false;
      }
      input.onCurrentTurnChanged?.({
        id: next.id,
        kind: currentTurnKind(next),
      });
    }
    if (result.preparationFailure !== undefined) {
      throw new RequestPreparationError(result.preparationFailure);
    }
    if (result.context) {
      preparedContext = result.context;
      thread = preparedContext.thread;
    }
    if (result.compaction) return compact(result.compaction);
    return result.drain;
  }

  async function compact(decision: Extract<CompactionDecision, { kind: "compact" }>) {
    await publishPhase("compacting");
    const result = await executeCompaction({
      deps,
      input,
      thread,
      currentTurn: currentTurn,
      allTurns,
      allBlocks,
      boundary: boundaryInput(),
      decision,
      settleResponses: (rows) => settlePendingSummary(rows),
      recordResponses: (rows, summarizer) => {
        pendingSummaryResponses = rows;
        pendingSummary = { kind: "compaction", turnId: currentTurn.id, summarizer };
      },
    });
    pendingSummaryResponses = [];
    pendingSummary = undefined;
    return acceptBoundary(result.successor);
  }

  async function exitRun(
    continueOnPending: boolean,
    cause: TerminalCause,
    compactIfWarned = false,
  ): Promise<boolean> {
    if (continueOnPending && cause.kind === "success") {
      pendingCompletion = { cause, compactIfWarned };
      return true;
    }
    const outcome = await deps.delivery.close({
      lease: input.lease,
      turnId: currentTurn.id,
      cause,
      localCancellation: () => (input.signal?.aborted ? abortTerminal() : null),
      settleSummaryResponses: () => settlePendingSummary(),
      continueOnPending,
    });
    if (outcome.kind === "continue") throw new Error("Terminal close cannot continue");
    currentTurn = outcome.completion.turn;
    return false;
  }
  const cancelTerminal: TerminalCause = { kind: "cancelled", reason: "cancelled" };
  const abortTerminal = (): TerminalCause =>
    input.signal?.reason === "shutdown"
      ? {
          kind: "failed",
          reason: "shutdown",
          error: "Runtime shut down before the response completed",
        }
      : cancelTerminal;
  const completeTerminal = (result: GenerateResult): TerminalCause => ({
    kind: "success",
    finishReason: result.finishReason,
  });
  const yieldExit = () =>
    input.signal?.aborted
      ? cancelExit()
      : exitRun(false, { kind: "success", finishReason: "end_turn" });

  const cancelExit = () => exitRun(false, abortTerminal());
  const isCancelled = () => input.signal?.aborted ?? false;

  async function cancellationRequested(): Promise<boolean> {
    const owned = await deps.runClaim.readOwned(input.lease);
    if (!owned) throw new LostRunError(input.lease);
    return owned.cancelRequested || isCancelled();
  }

  for (;;) {
    try {
      if (terminalControl) return currentTurn;

      async function iterate(): Promise<boolean> {
        if (
          yieldRequested ||
          (!queuedDrain &&
            currentTurn.role === "assistant" &&
            (await deps.delivery.yieldsAtBoundary(input.threadId)))
        )
          return yieldExit();

        if (await cancellationRequested()) return cancelExit();

        const completion = pendingCompletion;
        pendingCompletion = undefined;
        const postReplyCompaction =
          !!completion &&
          completion.compactIfWarned &&
          thread.kind !== "subagent" &&
          hasUncompactedCompactionNotes(allTurns);
        if (completion && !postReplyCompaction) {
          const closed = await deps.delivery.close({
            lease: input.lease,
            turnId: currentTurn.id,
            cause: completion.cause,
            localCancellation: () => (isCancelled() ? abortTerminal() : null),
            settleSummaryResponses: () => settlePendingSummary(),
            continueOnPending: true,
          });
          if (closed.kind === "completed") {
            currentTurn = closed.completion.turn;
            return false;
          }
        }

        if (initialCompaction.kind === "compact") {
          const firstDecision = initialCompaction;
          initialCompaction = { kind: "generate" };
          queuedDrain = await acceptBoundary({
            next: currentTurn,
            split: false,
            drain: { turns: [], blocks: [], events: [], ackIds: [] },
            compaction: firstDecision,
          });
        }
        let drain = queuedDrain;
        if (!drain) {
          const adopted = await deps.delivery.advanceBoundary(
            boundaryInput(compactionOverflow, iteration > 0 && !completion, postReplyCompaction),
          );
          compactionOverflow = false;
          if (completion && !adopted.split) return exitRun(false, completion.cause);
          drain = await acceptBoundary(adopted, postReplyCompaction);
        }

        queuedDrain = undefined;
        if (terminalControl) return false;
        if (yieldRequested) return yieldExit();
        if (isCancelled()) return cancelExit();
        if (!preparedContext)
          throw new Error("Request context must be prepared before assistant generation");
        const built = buildGenerateRequestFromAssembled({
          assembled: preparedContext,
          runInput: input,
        });
        const requestCreditedIds = preparedContext.creditedBlockIds;
        activeAgentContext = preparedContext.agentContext;
        preparedContext = undefined;
        credited.reset(requestCreditedIds);
        const planningBlockIds = credited.ids();
        thread = built.thread;
        const request = built.request;
        const mediaLinkWindowSeconds = requestCarriesMediaLink(request)
          ? linkWindowSeconds(built.resolvedModel, thread.kind, deps.mediaLinkWindowSeconds)
          : undefined;
        const requestParams = {
          mediaLinkWindowSeconds: mediaLinkWindowSeconds ?? null,
          modelId: request.model ?? deps.gateway.getDefaultModel() ?? null,
          effort: request.reasoning ?? null,
          wire: built.resolvedModel?.wire ?? null,
          resolvedEffort: resolvedEffort(built.resolvedModel ?? undefined, request.reasoning),
        };
        const gatewayCallId = crypto.randomUUID();
        request.correlation = {
          gatewayCallId,
          threadId: input.threadId,
          turnId: currentTurn.id,
          iteration,
          ...(built.agentSlug ? { agentSlug: built.agentSlug } : {}),
        };

        const inboxAckIds = drain.ackIds;
        let predictedCacheState: PrefixCacheState;
        try {
          predictedCacheState = await prefixCacheStateFor({
            threadId: input.threadId,
            model: built.resolvedModel,
            now: Date.now(),
            knownLocalTurns: allTurns,
            mediaLinkWindowSeconds,
          });
        } catch (cause) {
          predictedCacheState = { state: "cold", reason: "facts_unavailable" };
          emitEvent(eventSink, {
            level: "warn",
            source: "runtime.orchestrator",
            name: "prefix_cache_state.derive_failed",
            correlation: { threadId: input.threadId, turnId: currentTurn.id },
            payload: unknownToEventPayload(cause),
          });
        }
        deps.agentPresence?.requested(input.threadId, {
          agentName: thread.agentName,
        });

        try {
          deps.modelRequestDebug.capture({
            gatewayCallId,
            threadId: input.threadId,
            turnId: currentTurn.id,
            iteration,
            agentSlug: built.agentSlug,
            request,
            toolRegistry: deps.toolRegistry,
          });
        } catch (cause) {
          eventSink.emit({
            timestamp: new Date().toISOString(),
            level: "warn",
            source: "runtime.orchestrator",
            name: "model_request_debug.capture_failed",
            sensitivity: "safe",
            correlation: { threadId: input.threadId, turnId: currentTurn.id },
            payload: unknownToEventPayload(cause),
          });
        }

        await publishPhase("generating");
        let call: Awaited<ReturnType<ModelCall>>;
        const partialToolCalls = new Map<
          string,
          { toolName: string; arguments: string; targetRecorded: boolean }
        >();
        const deltaJournal = createDeltaJournal({
          threadId: input.threadId,
          appendEvents: (threadId, events) => eventWriter.appendEvents(threadId, events),
          eventSink,
          scope: "model_request",
        });
        let streamFailure: { cause: unknown } | undefined;
        try {
          call = await deps.modelCall({
            owner: {
              userId: thread.userId,
              rootThreadId: thread.rootThreadId,
              threadId: input.threadId,
              turnId: currentTurn.id,
            },
            request,
            responseId: gatewayCallId,
            async beforeDispatch() {
              if (await cancellationRequested()) throw new CompactionCancelledError();
              iteration += 1;
            },
            async observe(event) {
              if (thread.kind === "subagent" && event.type === "tool_call.delta") {
                let partialCall = partialToolCalls.get(event.id);
                const firstDelta = partialCall === undefined;
                if (!partialCall) {
                  partialCall = { toolName: event.name, arguments: "", targetRecorded: false };
                  partialToolCalls.set(event.id, partialCall);
                } else if (event.name) {
                  partialCall.toolName = event.name;
                }

                if (!partialCall.targetRecorded) {
                  partialCall.arguments += event.argumentsDelta;
                  const partialInput = parsePartialToolActivityInput(
                    partialCall.toolName,
                    partialCall.arguments,
                  );
                  const hasTarget = hasPartialToolActivityTarget(
                    partialCall.toolName,
                    partialInput,
                  );
                  if (
                    (firstDelta && showsPartialToolActivityBeforeTarget(partialCall.toolName)) ||
                    hasTarget
                  ) {
                    const currentTool = {
                      toolCallId: event.id,
                      toolName: partialCall.toolName,
                      input: partialInput,
                    };
                    await appendSubagentActivityForToolChangeBestEffort({
                      recordCurrentTool: () =>
                        deps.runClaim.setCurrentTool(input.lease, currentTool),
                      currentTool,
                      eventWriter,
                      readActivity: (threadId) =>
                        readThreadActivity(
                          {
                            threads: repos.threads,
                            statusReader: deps.runClaim,
                            executionReports: deps.repos.executionReports,
                          },
                          threadId,
                        ),
                      parentThreadId: thread.parentThreadId as ThreadId,
                      childThreadId: thread.id,
                      eventSink,
                    });
                    partialCall.targetRecorded = hasTarget;
                    if (hasTarget) partialCall.arguments = "";
                  }
                }
              }

              const mapped = mapStreamEvent(event);
              if (mapped) {
                await deltaJournal.push(mapped);
              }

              if (event.type === "end" || event.type === "error") {
                await deltaJournal.flush();
              }
            },
          });
        } catch (cause) {
          streamFailure = { cause };
          throw cause;
        } finally {
          deltaJournal.seal();
          try {
            await deltaJournal.flush();
          } catch (flushError) {
            // biome-ignore lint/correctness/noUnsafeFinally: required failure precedence.
            if (streamFailure === undefined) throw flushError;
            emitEvent(eventSink, {
              level: "error",
              source: "runtime.orchestrator",
              name: "delta_journal.flush_failed",
              correlation: { threadId: input.threadId, turnId: currentTurn.id },
              payload: unknownToEventPayload(flushError),
            });
          }
        }

        if (call.kind === "credits_exhausted") {
          if (await cancellationRequested()) return cancelExit();
          return exitRun(false, errorTerminal(creditsExhaustedError()));
        }
        const { result, error: event } = call;
        if (event && !isCancelled()) {
          if (event.code === "context_overflow") {
            if (result) {
              const paid = await persistModelResponse({
                deps,
                runInput: input,
                currentTurn,
                responseId: call.responseId,
                computedCost: call.cost,
                result: { ...result, content: [], toolCalls: [], finishReason: "error" },
                requestMessageCount: request.messages.length,
                requestParams,
                predictedCacheState,
                blockSeq: 0,
                inboxAckIds: [],
              });
              currentTurn = paid.updatedTurn;
            }
            if (retriedContextOverflow) {
              return exitRun(false, {
                kind: "failed",
                reason: "context_window_exceeded",
                error: "Model context overflowed after compaction retry",
              });
            }
            retriedContextOverflow = true;
            compactionOverflow = true;
            return true;
          }
          return exitRun(false, {
            kind: "failed",
            reason: event.code,
            error: meridianErrorFromGateway(event.code, event.message, event.retryable),
            ...(event.providerError ? { providerError: event.providerError } : {}),
          });
        }

        if (isCancelled()) {
          if (result) {
            currentTurn = await settleCancelledResponse({
              deps,
              runInput: input,
              currentTurn,
              blockSeq: allBlocks.filter((b) => (b.turnId as string) === (currentTurn.id as string))
                .length,
              allBlocks,
              result,
              responseId: call.responseId,
              computedCost: call.cost,
              requestMessageCount: request.messages.length,
              requestParams,
              predictedCacheState,
            });
          }
          return exitRun(false, abortTerminal());
        }

        if (!result) {
          return exitRun(false, errorTerminal("Stream ended without result"));
        }

        let blockSeq = allBlocks.filter(
          (b) => (b.turnId as string) === (currentTurn.id as string),
        ).length;
        const { builtins, deferred, connectionGrant, connections: heldConnections } = built.held;
        const advertisedTools = request.tools ?? [];
        const policy = new Set(
          advertisedTools.map(({ name }) => name).filter((name) => Object.hasOwn(builtins, name)),
        );
        const heldTools = Object.keys(builtins).flatMap((name) => {
          const registration = deps.toolRegistry.getRegistration(name);
          return registration?.execution.type === "server" ? [registration.definition] : [];
        });
        const callableTools = advertisedTools.filter(({ name }) => policy.has(name));
        const afterCompaction = allTurns.some(
          (turn) => turn.role === "compaction" && turn.status === "complete",
        );
        const deferredNames = new Set(deferred);
        const deferredTools = heldTools.filter(({ name }) => deferredNames.has(name));
        const persistedResponse = await persistModelResponse({
          deps,
          deferredBuiltin:
            result.finishReason === "tool_use" && policy.has("mcp_call")
              ? (call) => deferredBuiltinCall(call, (name) => deferredNames.has(name))
              : undefined,
          runInput: input,
          currentTurn,
          result,
          responseId: call.responseId,
          computedCost: call.cost,
          requestMessageCount: request.messages.length,
          requestParams,
          predictedCacheState,
          blockSeq,
          inboxAckIds,
        });
        currentTurn = persistedResponse.updatedTurn;
        blockSeq = persistedResponse.nextBlockSeq;
        const responseId = persistedResponse.responseId;
        const { toolCalls: toolCallsFromResult, deferredBuiltins } = persistedResponse;
        allBlocks.push(...persistedResponse.createdBlocks);

        if (result.finishReason === "error") {
          return exitRun(false, errorTerminal("Model returned error finish reason"));
        }
        if (result.finishReason === "max_tokens") {
          return exitRun(false, errorTerminal("Model exhausted its output tokens", "max_tokens"));
        }

        if (result.finishReason === "tool_use" && toolCallsFromResult.length > 0) {
          const reply = createReplyMutations();
          try {
            if (isCancelled()) {
              return cancelExit();
            }

            const modelRoute = { model: result.model, provider: result.provider };
            const batchOutcomes: ToolDispatchOutcome[] = [];
            for (const call of toolCallsFromResult) {
              if (isCancelled()) {
                return cancelExit();
              }

              if (!policy.has(call.name)) {
                const ownName = connectionGrant.call
                  ? await deps.connections?.ownNameRefusal(heldConnections, call.name)
                  : null;
                emitWrongCall(eventSink, modelRoute, call, "unknown_tool");
                const persistedRejection = await persistToolOutcome({
                  deps,
                  lease: input.lease,
                  threadId: input.threadId,
                  turn: currentTurn,
                  call,
                  outcome: toolPolicyDenial(call.name, ownName, callableTools),
                  blockSeq,
                });
                blockSeq = persistedRejection.nextBlockSeq;
                allBlocks.push(persistedRejection.block);

                continue;
              }

              await publishPhase("waiting");
              const blockSeqRef = { value: blockSeq };
              const dispatched = await dispatchToolCall(
                {
                  toolExecutor: deps.toolExecutor,
                  childRunCoordinator: deps.childRunCoordinator,
                  eventSink,
                  persistenceDeps: deps,
                  delivery: deps.delivery,
                  executionReports: deps.repos.executionReports,
                  readSnapshot: deps.repos.readSnapshot,
                  runClaim: deps.runClaim,
                  documentEvidence: deps.documentEvidence,
                  askRequests: deps.askRequests,
                },
                call,
                {
                  thread,
                  lease: input.lease,
                  agentSlug: built.agentSlug,
                  workBinding: built.workBinding,
                  responseId,
                  threadId: input.threadId,
                  currentTurn,
                  signal: input.signal,
                  allBlocks,
                  blockSeqRef,
                  allTurns,
                  planningBlockIds,
                  credited,
                  replyMutations: reply,
                  modelRoute,
                  policy,
                  heldConnections,
                  connectionGrant,
                  heldTools,
                  afterCompaction,
                  deferredTools,
                  advertisedTools: callableTools,
                  ...(built.resolvedModel ? { model: built.resolvedModel } : {}),
                },
                deferredBuiltins.get(call.id),
              );
              blockSeq = blockSeqRef.value;

              if (dispatched.kind === "cancelled" || isCancelled()) return cancelExit();
              batchOutcomes.push(dispatched);
            }
            const batchDisposition = reduceToolBatch(batchOutcomes);
            if (isCancelled()) {
              return cancelExit();
            }

            if (batchDisposition.kind === "end") {
              if (batchDisposition.cause === "asked") {
                return exitRun(false, {
                  kind: "asked",
                  askId: batchDisposition.askId,
                });
              }
              return exitRun(true, completeTerminal(result));
            }

            return true;
          } finally {
            reply.clear();
          }
        }

        return exitRun(true, completeTerminal(result), true);
      }
      while (await iterate()) {
        /* The next request starts only after its boundary commits. */
      }
    } catch (err) {
      if (err instanceof LostRunError) {
        currentTurn = (await deps.repos.turns.findById(currentTurn.id)) ?? currentTurn;
        return currentTurn;
      }
      const owned = await deps.runClaim.readOwned(input.lease);
      if (
        input.signal?.aborted ||
        err instanceof CompactionCancelledError ||
        owned?.cancelRequested
      ) {
        await exitRun(false, abortTerminal());
      } else if (currentTurnKind(currentTurn) === "compaction") {
        emitEvent(eventSink, {
          level: "error",
          source: "runtime.compaction",
          name: "successor.failed",
          correlation: { threadId: input.threadId, turnId: currentTurn.id },
          payload: unknownToEventPayload(err),
        });
        const optional = readCompactionTrigger(currentTurn.metadata) === "manual";
        let failed: Awaited<ReturnType<typeof failCompactionSuccessor>>;
        try {
          failed = await failCompactionSuccessor({
            deps,
            threadId: input.threadId,
            placeholder: currentTurn,
            failure: err,
            optional,
            boundary: boundaryInput(),
            settleResponses: () => settlePendingSummary(),
          });
        } catch (failure) {
          const latest = await deps.runClaim.readOwned(input.lease).catch(() => null);
          if (input.signal?.aborted || latest?.cancelRequested) {
            await exitRun(false, abortTerminal());
            return currentTurn;
          }
          throw failure;
        }
        pendingSummaryResponses = [];
        pendingSummary = undefined;
        queuedDrain = await acceptBoundary(failed);
        if (optional && !terminalControl) continue;
      } else if (
        err instanceof RequestPreparationError ||
        err instanceof MediaResolutionError ||
        err instanceof ThreadConversationContextError
      ) {
        throw err instanceof RequestPreparationError ? err : new RequestPreparationError(err);
      } else {
        emitEvent(eventSink, {
          level: "error",
          source: "runtime.orchestrator",
          name: "execution.failed",
          correlation: { threadId: input.threadId, turnId: currentTurn.id },
          payload: unknownToEventPayload(err),
        });
        await exitRun(
          false,
          errorTerminal(err instanceof Error ? err.message : String(err), "execution_error"),
        );
      }
    }
    break;
  }
  return currentTurn;
}
