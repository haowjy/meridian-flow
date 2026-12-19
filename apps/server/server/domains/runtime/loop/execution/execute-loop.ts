import { createReplyMutations } from "@meridian/agent-edit/integration";
import { meridianErrorFromGateway, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ProjectId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  Block,
  HeldCallReason,
  Thread,
  ThreadWorkBinding,
  Turn,
} from "@meridian/contracts/threads";
import type { GenerateRequest, GenerateResult } from "@meridian-flow/runtime/gateway";
import {
  type AgentLoopConfig,
  type RuntimeEvent,
  type RuntimeEventSink,
  runAgentLoop,
} from "@meridian-flow/runtime/loop";
import { emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import {
  nextTurnPosition,
  readThreadActivity,
  ThreadConversationContextError,
  writeTargetSwitchMetadata,
} from "../../../threads/index.js";
import type { ComputedModelCost } from "../../costing/pricing.js";
import {
  creditsExhaustedError,
  type ModelCallByoFunding,
  type ModelCallOutcome,
} from "../../model-call.js";
import { MediaResolutionError } from "../../ports/media-resolver.js";
import { appendSubagentActivityForToolChangeBestEffort } from "../../spawn/activity-event.js";
import { admitRun } from "../../spawn/run-admission.js";
import { wrappedBuiltinCall } from "../../tools/mcp-tools.js";
import type { ResolvedToolSurface } from "../../tools/types.js";
import { emitWrongCall } from "../../tools/wrong-call.js";
import {
  CompactionCancelledError,
  executeCompaction,
  recordCompactionSummary,
} from "../compaction/compaction-phase.js";
import { failCompactionSuccessor } from "../compaction/compaction-successor.js";
import type { CompactionDecision } from "../compaction/decision.js";
import { hasUncompactedCompactionNotes } from "../compaction/notes-step.js";
import { createLocalTurn, currentTurnKind, readCompactionTrigger } from "../controls/local-turn.js";
import {
  byoCachePartition,
  FLOW_CACHE_PARTITION,
  LOOP_RUNNER,
  resolvedEffort,
} from "../controls/thread-setup.js";
import {
  type AdoptedBatch,
  type DeliveryBoundary,
  LostRunError,
} from "../delivery/runtime-delivery.js";
import {
  prepareAdoptedWriterTurn,
  prepareBoundaryRequest,
} from "../lifecycle/boundary-preparation.js";
import { CreditedBlocks } from "../lifecycle/frontier-recording.js";
import type { OrchestratorDeps } from "../lifecycle/orchestrator.js";
import { abortTerminal, errorTerminal, RequestPreparationError } from "../lifecycle/run-failure.js";
import {
  deriveTurnRoute,
  fundingForRoute,
  readTurnPayer,
  type TurnPayer,
  type TurnRoute,
} from "../lifecycle/runner-selection.js";
import { settleSummaryResponses } from "../lifecycle/settle-summary-responses.js";
import { toolPolicyDenial } from "../permissions/index.js";
import type { ThreadPhase } from "../ports.js";
import {
  createPrefixCacheStateService,
  linkWindowSeconds,
  predictPrefixCacheStateBestEffort,
} from "../prefix-cache-state.js";
import type { drainInbox } from "../prompt/inbox-context.js";
import { requestCarriesMediaLink } from "../prompt/media-link-window.js";
import { recordReferenceEvidence } from "../prompt/reference-context.js";
import type { AssembledNextTurnContext } from "../prompt/turn-context-assembly.js";
import type { RunLoopInput } from "../run-turn-port.js";
import { createDeltaJournal } from "./delta-journal.js";
import type { TerminalCause } from "./execution-finalizer.js";
import {
  hasPartialToolActivityTarget,
  parsePartialToolActivityInput,
  showsPartialToolActivityBeforeTarget,
} from "./partial-tool-activity.js";
import {
  persistModelResponse,
  persistToolOutcome,
  persistToolResult,
  publishLeasePhase,
} from "./request-settlement.js";
import { mapStreamEvent } from "./streaming.js";
import { dispatchToolCall, reduceToolBatch, type ToolDispatchOutcome } from "./tool-dispatch.js";
import { resolveHeldTools } from "./tool-updates.js";

type PersistedResponse = Awaited<ReturnType<typeof persistModelResponse>> & {
  result: GenerateResult;
};
type RequestParams = Parameters<typeof persistModelResponse>[0]["requestParams"];

type BuiltGenerateRequest = {
  workBinding?: ThreadWorkBinding;
  request: GenerateRequest;
  agentSlug: string | null;
  thread: Thread;
  resolvedModel: AssembledNextTurnContext["resolvedModel"];
  agentContext: AssembledNextTurnContext["agentContext"];
  held: ResolvedToolSurface;
};

function buildGenerateRequestFromAssembled(input: {
  assembled: AssembledNextTurnContext;
  runInput: RunLoopInput;
  registry: OrchestratorDeps["toolRegistry"];
}): BuiltGenerateRequest {
  const { assembled } = input;
  return {
    thread: assembled.thread,
    workBinding: assembled.workBinding,
    agentSlug: assembled.agentSlug,
    resolvedModel: assembled.resolvedModel,
    agentContext: assembled.agentContext,
    held: resolveHeldTools(assembled.held, assembled.declaredTools, input.registry),
    request: {
      ...assembled.generateRequest,
      signal: input.runInput.signal,
    },
  };
}

export type ExecuteLoopResult =
  | { kind: "completed"; turn: Turn }
  | {
      kind: "handoff";
      turn: Turn;
      thread: Thread;
      context: AssembledNextTurnContext;
      payer: TurnPayer;
      turns: Turn[];
      blocks: Block[];
      inboxAckIds: string[];
    };

export async function executeLoop({
  deps,
  input,
  thread,
  reservedTurn,
  initialTurns,
  inheritedBlocks,
  initialContext,
  initialPayer,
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
  initialPayer: TurnPayer;
  initialCompaction: CompactionDecision;
  initialExecutionAdmitted: boolean;
  carriedReservedFor: readonly string[];
}): Promise<ExecuteLoopResult> {
  const { repos, eventWriter } = deps;
  const eventSink = deps.eventSink;
  const { prefixCacheStateFor } = createPrefixCacheStateService({ repos });

  const publishPhase = (phase: ThreadPhase) => publishLeasePhase(deps, input.lease, phase);

  // Flow records what the run did through its own settlement; the lease phase is the only event
  // the loop's host acts on until a harness runner reports through the same sink.
  const events: RuntimeEventSink = {
    async emit(event) {
      if (event.type === "phase") await publishPhase(event.phase);
    },
  };

  let currentTurn: Turn = reservedTurn;
  let currentTurnPayer: TurnPayer = readTurnPayer(reservedTurn) ?? initialPayer;
  const activePayer = (): TurnPayer => readTurnPayer(currentTurn) ?? currentTurnPayer;
  let carriedReservedFor = initialCarriedReservedFor;
  const requestedReplyTurnId = "replyTurnId" in input ? input.replyTurnId : undefined;
  let preferredSuccessorTurnId =
    requestedReplyTurnId && reservedTurn.id !== requestedReplyTurnId
      ? requestedReplyTurnId
      : undefined;
  let preparedContext: AssembledNextTurnContext | undefined = initialContext;
  let activeAgentContext = initialContext?.agentContext;
  let pendingSummaryResponses: import("../../ports/conversation-summarizer.js").SummaryResponse[] =
    [];
  let pendingSummary:
    | {
        kind: "compaction";
        turnId: TurnId;
        summarizer: import("../../ports/conversation-summarizer.js").SummaryOutcome["summarizer"];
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
  const localTurnIds = allTurns
    .filter((turn) => turn.threadId === input.threadId)
    .map((turn) => turn.id as TurnId);
  const localBlocks =
    localTurnIds.length === 0 ? [] : await repos.blocks.listByTurnIds(localTurnIds);
  const localTurnOrder = new Map(localTurnIds.map((id, index) => [id as string, index]));
  localBlocks.sort(
    (left, right) =>
      (localTurnOrder.get(left.turnId) ?? 0) - (localTurnOrder.get(right.turnId) ?? 0) ||
      left.sequence - right.sequence,
  );
  const allBlocks: Block[] = [...inheritedBlocks, ...localBlocks];
  let queuedDrain: Awaited<ReturnType<typeof drainInbox>> | undefined = {
    turns: [],
    blocks: [],
    events: [],
    ackIds: (await deps.delivery.readPendingProjection(input.threadId)).run?.messageIds ?? [],
  };
  let executionSelector: TurnId | null = initialExecutionAdmitted ? reservedTurn.id : null;
  let terminalControl = false;
  let runnerHandoff: Extract<ExecuteLoopResult, { kind: "handoff" }> | undefined;
  let yieldRequested = false;
  let continuingTask = false;
  // A tool call moved this chat's write target: the next boundary completes this turn and
  // starts a successor turn pinned to the chat's live target.
  let retargetPending = false;
  let iteration = 0;
  let pendingCompletion: { cause: TerminalCause; compactIfWarned: boolean } | undefined;
  let compactionOverflow = false;
  let retriedContextOverflow = false;

  function boundaryInput(
    overflow = false,
    inRunContinuation = false,
    completingReply = false,
    retarget = false,
  ): DeliveryBoundary {
    return {
      lease: input.lease,
      currentTurn: currentTurn,
      completing: completingReply,
      ...(retarget ? { retarget: true } : {}),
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
          existingBlocks: allBlocks,
          creditedIds: () => [...credited.ids(), ...blocks.map((block) => block.id)],
          signal: input.signal,
        }),
      prepareNextContext: async (drain, _current, selection) => {
        const payer = activePayer();
        if (
          !overflow &&
          !retarget &&
          preparedContext &&
          drain.turns.length === 0 &&
          drain.blocks.length === 0
        ) {
          const modelId =
            preparedContext.resolvedModel?.id ?? preparedContext.generateRequest.model;
          return {
            events: [],
            turns: [],
            blocks: [],
            requiresSplit: false,
            context: preparedContext,
            payer,
            route: deriveTurnRoute(payer, modelId, deps.modelMaker),
          };
        }
        const latestUserTurn =
          [...drain.turns].reverse().find((turn) => turn.role === "user") ??
          [...allTurns].reverse().find((turn) => turn.role === "user");
        const pinned = retarget ? selection.thread : currentTurn;
        const replyBinding: ThreadWorkBinding | undefined = pinned.workId
          ? { workId: pinned.workId, draftId: pinned.draftId }
          : undefined;
        const prepared = await prepareBoundaryRequest({
          deps,
          thread,
          threadId: input.threadId,
          referenceTurnId: latestUserTurn?.id ?? currentTurn.id,
          currentTurnId: currentTurn.id,
          ...(replyBinding ? { workBinding: replyBinding } : {}),
          turns: completingReply
            ? allTurns.map((turn) =>
                turn.id === currentTurn.id ? { ...turn, status: "complete" as const } : turn,
              )
            : allTurns,
          blocks: allBlocks,
          payer,
          drain,
          baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
          readReferences: false,
          inRunContinuation,
          agentContext: drain.events.length === 0 ? activeAgentContext : undefined,
          signal: input.signal,
          ...(overflow ? { compactionOverflow: true } : {}),
          outstanding: selection.outstanding,
        });
        const nextModelId =
          prepared.assembled.resolvedModel?.id ?? prepared.assembled.generateRequest.model;
        if (retarget && pinned.draftId !== currentTurn.draftId) {
          const prev = prepared.turns.at(-1) ?? drain.turns.at(-1) ?? allTurns.at(-1) ?? null;
          const divider = createLocalTurn({
            threadId: input.threadId,
            position: nextTurnPosition(prev),
            prevTurnId: (prev?.id as TurnId | undefined) ?? null,
            role: "system",
            origin: "system",
            status: "complete",
            metadata: writeTargetSwitchMetadata({
              draftId: pinned.draftId,
              draftLabel: pinned.draftId
                ? ((await deps.workContext.readBinding(input.threadId, replyBinding)).draftLabel ??
                  null)
                : null,
            }),
          });
          divider.completedAt = divider.createdAt;
          prepared.turns.push(divider);
          prepared.events.push({ type: "turn.created", turn: divider });
        }
        return {
          events: prepared.events,
          turns: prepared.turns,
          blocks: prepared.blocks,
          requiresSplit: prepared.events.length > 0,
          compaction: prepared.compaction,
          context: prepared.assembled,
          payer,
          route: deriveTurnRoute(payer, nextModelId, deps.modelMaker),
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
      await announceCompleted(result.completed);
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
      const nextPayer = readTurnPayer(next) ?? result.payer;
      if (nextPayer) currentTurnPayer = nextPayer;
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
    if (
      !result.compaction &&
      currentTurn.role === "assistant" &&
      (currentTurn.runnerKind ?? LOOP_RUNNER) !== LOOP_RUNNER &&
      preparedContext
    ) {
      runnerHandoff = {
        kind: "handoff",
        turn: currentTurn,
        thread,
        context: preparedContext,
        payer: activePayer(),
        turns: allTurns,
        blocks: allBlocks,
        inboxAckIds: result.drain.ackIds,
      };
      return result.drain;
    }
    if (result.compaction) return compact(result.compaction);
    return result.drain;
  }

  async function compact(decision: Extract<CompactionDecision, { kind: "compact" }>) {
    await events.emit({ type: "phase", phase: "compacting" });
    const result = await executeCompaction({
      deps,
      input,
      thread,
      currentTurn: currentTurn,
      payer: activePayer(),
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

  async function closeRun(cause: TerminalCause): Promise<void> {
    const outcome = await deps.delivery.close({
      lease: input.lease,
      turnId: currentTurn.id,
      cause,
      localCancellation: () => (input.signal?.aborted ? abortTerminal(input.signal) : null),
      settleSummaryResponses: () => settlePendingSummary(),
    });
    if (outcome.kind === "continue") throw new Error("Terminal close cannot continue");
    currentTurn = outcome.completion.turn;
    await announceClosed(cause);
  }

  async function announceCompleted(turn: Turn): Promise<void> {
    if (turn.status === "complete" || turn.status === "awaiting_answer")
      await events.emit({ type: "turn.completed", turnId: turn.id, runnerKind: LOOP_RUNNER });
  }

  async function announceClosed(cause: TerminalCause): Promise<void> {
    await announceCompleted(currentTurn);
    if (cause.kind === "asked" && currentTurn.status === "awaiting_answer")
      await events.emit({ type: "run.suspended", reason: "asked", askId: cause.askId });
  }
  const completeTerminal = (result: GenerateResult): TerminalCause => ({
    kind: "success",
    finishReason: result.finishReason,
  });
  let yielded = false;
  async function yieldExit(): Promise<void> {
    if (input.signal?.aborted) {
      await cancelExit();
      return;
    }
    await closeRun({ kind: "success", finishReason: "end_turn" });
    yielded = true;
    await events.emit({ type: "run.suspended", reason: "yielded" });
  }

  const cancelExit = () => closeRun(abortTerminal(input.signal));
  const isCancelled = () => input.signal?.aborted ?? false;

  async function cancellationRequested(): Promise<boolean> {
    const owned = await deps.runClaim.readOwned(input.lease);
    if (!owned) throw new LostRunError(input.lease);
    return owned.cancelRequested || isCancelled();
  }

  type LoopStep = {
    built: BuiltGenerateRequest;
    route: TurnRoute;
    inboxAckIds: string[];
    gatewayCallId: string;
    planningBlockIds: readonly string[];
    mediaLinkWindowSeconds: number | undefined;
    requestParams: Omit<RequestParams, "cachePartition">;
  };
  type StepCallOutcome = {
    call: ModelCallOutcome<"writer_credits" | ModelCallByoFunding>;
    requestStartedAt: number;
  };
  type ToolBatchCall = PersistedResponse["toolCalls"][number] & { response: PersistedResponse };
  const stop = { kind: "stop", outcome: undefined } as const;

  const loop: AgentLoopConfig<LoopStep, StepCallOutcome, ToolBatchCall, void> = {
    events,
    ...(input.signal ? { signal: input.signal } : {}),

    async nextStep() {
      if (yieldRequested) {
        await yieldExit();
        return stop;
      }

      if (await cancellationRequested()) {
        await cancelExit();
        return stop;
      }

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
          currentTurn,
          cause: completion.cause,
          localCancellation: () => (isCancelled() ? abortTerminal(input.signal) : null),
          settleSummaryResponses: () => settlePendingSummary(),
          continueOnPending: true,
        });
        if (closed.kind === "completed") {
          currentTurn = closed.completion.turn;
          await announceClosed(completion.cause);
          return stop;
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
        const retarget = retargetPending;
        const adopted = await deps.delivery.advanceBoundary(
          boundaryInput(
            compactionOverflow,
            iteration > 0 && !completion && !retarget,
            postReplyCompaction,
            retarget,
          ),
        );
        compactionOverflow = false;
        retargetPending = false;
        if (completion && !adopted.split) {
          await closeRun(completion.cause);
          return stop;
        }
        drain = await acceptBoundary(adopted, postReplyCompaction);
      }

      queuedDrain = undefined;
      if (terminalControl || runnerHandoff) return stop;
      if (yieldRequested) {
        await yieldExit();
        return stop;
      }
      if (isCancelled()) {
        await cancelExit();
        return stop;
      }
      if (!preparedContext)
        throw new Error("Request context must be prepared before assistant generation");
      const built = buildGenerateRequestFromAssembled({
        assembled: preparedContext,
        registry: deps.toolRegistry,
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
      const modelId = request.model ?? deps.gateway.getDefaultModel() ?? null;
      const stepRoute = deriveTurnRoute(
        activePayer(),
        built.resolvedModel?.id ?? modelId ?? undefined,
        deps.modelMaker,
      );
      const requestParams = {
        mediaLinkWindowSeconds: mediaLinkWindowSeconds ?? null,
        modelId,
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

      return {
        kind: "generate",
        step: {
          built,
          route: stepRoute,
          inboxAckIds: drain.ackIds,
          gatewayCallId,
          planningBlockIds,
          mediaLinkWindowSeconds,
          requestParams,
        },
      };
    },

    async invokeModel({ built, route, gatewayCallId }, ctx) {
      await ctx.emit({ type: "phase", phase: "generating" });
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
      let requestStartedAt = Date.now();
      try {
        const call = await deps.modelCall({
          owner: {
            userId: thread.userId,
            rootThreadId: thread.rootThreadId,
            threadId: input.threadId,
            turnId: currentTurn.id,
          },
          request: built.request,
          responseId: gatewayCallId,
          funding: fundingForRoute(route),
          async beforeDispatch() {
            if (await cancellationRequested()) throw new CompactionCancelledError();
            requestStartedAt = Date.now();
            iteration += 1;
          },
          async observe(event) {
            await ctx.emit({ type: "stream", event });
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
                const hasTarget = hasPartialToolActivityTarget(partialCall.toolName, partialInput);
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
                    recordCurrentTool: () => deps.runClaim.setCurrentTool(input.lease, currentTool),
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
        return { call, requestStartedAt };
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
    },

    async settleResponse(outcome, step, ctx) {
      const { call, requestStartedAt } = outcome;
      const { built, route } = step;
      const request = built.request;
      if (call.kind === "credits_exhausted") {
        if (await cancellationRequested()) await cancelExit();
        else await closeRun(errorTerminal(creditsExhaustedError()));
        return stop;
      }
      const cachePartition =
        route.kind === "byo_api_key"
          ? byoCachePartition(route.credentialId, call.credentialVersion ?? 0)
          : FLOW_CACHE_PARTITION;
      const requestParams: RequestParams = { ...step.requestParams, cachePartition };
      const persist = async (
        { responseId, cost }: { responseId: string; cost: ComputedModelCost },
        settled: GenerateResult,
        extra: Pick<
          Parameters<typeof persistModelResponse>[0],
          "inboxAckIds" | "wrappedBuiltin"
        > = {
          inboxAckIds: [],
        },
      ) => {
        const predictedCacheState = await predictPrefixCacheStateBestEffort(
          prefixCacheStateFor,
          {
            threadId: input.threadId,
            model: built.resolvedModel,
            cachePartition,
            now: requestStartedAt,
            knownLocalTurns: allTurns,
            mediaLinkWindowSeconds: step.mediaLinkWindowSeconds,
          },
          { eventSink, turnId: currentTurn.id },
        );
        const persisted = await persistModelResponse({
          deps,
          ...extra,
          runInput: input,
          currentTurn,
          result: settled,
          responseId,
          computedCost: cost,
          requestMessageCount: request.messages.length,
          requestParams,
          predictedCacheState,
          blockSeq: allBlocks.filter((b) => (b.turnId as string) === (currentTurn.id as string))
            .length,
        });
        currentTurn = persisted.updatedTurn;
        allBlocks.push(...persisted.createdBlocks);
        return persisted;
      };
      if (call.kind !== "dispatched") {
        if (call.result && call.cost) {
          await ctx.emit({ type: "response.completed", response: call.result });
          await persist({ responseId: call.responseId, cost: call.cost }, call.result);
        }
        if (await cancellationRequested()) await cancelExit();
        else
          await closeRun({
            kind: "failed",
            reason: call.kind,
            error: meridianErrorFromSystem(call.kind, call.message),
            ...(call.providerError ? { providerError: call.providerError } : {}),
            ...(route.kind === "byo_api_key" ? { byoProvider: route.provider } : {}),
          });
        return stop;
      }
      const { result, error: event } = call;
      if (result) await ctx.emit({ type: "response.completed", response: result });
      if (event && !isCancelled()) {
        if (event.code === "context_overflow") {
          if (result)
            await persist(call, { ...result, content: [], toolCalls: [], finishReason: "error" });
          if (retriedContextOverflow) {
            await closeRun({
              kind: "failed",
              reason: "context_window_exceeded",
              error: "Model context overflowed after compaction retry",
            });
            return stop;
          }
          retriedContextOverflow = true;
          compactionOverflow = true;
          return { kind: "retry" };
        }
        if (result) await persist(call, result);
        await closeRun({
          kind: "failed",
          reason: event.code,
          error: meridianErrorFromGateway(event.code, event.message, event.retryable),
          ...(event.providerError ? { providerError: event.providerError } : {}),
        });
        return stop;
      }

      if (isCancelled()) {
        if (result) await persist(call, result);
        await closeRun(abortTerminal(input.signal));
        return stop;
      }

      if (!result) {
        await closeRun(errorTerminal("Stream ended without result"));
        return stop;
      }

      const { held } = built;
      const persisted = await persist(call, result, {
        wrappedBuiltin:
          result.finishReason === "tool_use" && held.builtins.has("mcp_call")
            ? (call) => wrappedBuiltinCall(call, held.builtins)
            : undefined,
        inboxAckIds: step.inboxAckIds,
      });

      if (result.finishReason === "error") {
        await closeRun(errorTerminal("Model returned error finish reason"));
        return stop;
      }
      if (result.finishReason === "max_tokens") {
        await closeRun(errorTerminal("Model exhausted its output tokens", "max_tokens"));
        return stop;
      }
      if (result.finishReason === "tool_use" && persisted.toolCalls.length > 0) {
        const response = { ...persisted, result };
        return {
          kind: "tools",
          calls: persisted.toolCalls.map((call) => ({ ...call, response })),
        };
      }
      // The reply is done; the next step closes the turn unless the inbox continues it.
      pendingCompletion = { cause: completeTerminal(result), compactIfWarned: true };
      return { kind: "retry" };
    },

    async executeTools(calls, { built, planningBlockIds }, ctx) {
      const { response } = calls[0] ?? {};
      if (!response) throw new Error("Tool batch arrived without its response");
      const { result, responseId, wrappedBuiltins } = response;
      const { held } = built;
      let blockSeq = response.nextBlockSeq;
      const cancelled = async () => {
        await cancelExit();
        return stop;
      };
      const reply = createReplyMutations();
      try {
        if (isCancelled()) return cancelled();

        const modelRoute = { model: result.model, provider: result.provider };
        const batchOutcomes: ToolDispatchOutcome[] = [];
        let retargetedTo: string | null = null;
        for (const { response: _, ...call } of calls) {
          if (isCancelled()) return cancelled();

          if (retargetedTo !== null) {
            const skipped = await persistToolResult({
              deps,
              delivery: deps.delivery,
              lease: input.lease,
              threadId: input.threadId,
              turnId: currentTurn.id,
              sequence: blockSeq,
              toolCallId: call.id,
              content: [
                {
                  type: "text",
                  text: `Skipped: the write target changed to ${retargetedTo} before this call ran. Run it again if you still need it.`,
                },
              ],
              result: { refusal: "write_target_changed" } satisfies { refusal: HeldCallReason },
              isError: false,
            });
            blockSeq = skipped.nextSequence;
            allBlocks.push(skipped.block);
            await ctx.emit({
              type: "tool.start",
              callId: call.id,
              name: call.name,
              input: call.arguments,
            });
            await ctx.emit({ type: "tool.end", callId: call.id, name: call.name, isError: false });
            continue;
          }

          if (!held.builtins.has(call.name)) {
            const ownName = held.connections.grant.call
              ? await deps.connections?.ownNameRefusal(held.connections.triples, call.name)
              : null;
            emitWrongCall(
              eventSink,
              { route: modelRoute, threadId: input.threadId, turnId: currentTurn.id },
              call,
              "unknown_tool",
            );
            const persistedRejection = await persistToolOutcome({
              deps,
              lease: input.lease,
              threadId: input.threadId,
              turn: currentTurn,
              call,
              outcome: toolPolicyDenial(
                call.name,
                ownName,
                built.request.tools?.filter(({ name }) => held.builtins.has(name)) ?? [],
              ),
              blockSeq,
            });
            blockSeq = persistedRejection.nextBlockSeq;
            allBlocks.push(persistedRejection.block);
            await ctx.emit({
              type: "tool.start",
              callId: call.id,
              name: call.name,
              input: call.arguments,
            });
            await ctx.emit({ type: "tool.end", callId: call.id, name: call.name, isError: true });
            continue;
          }

          await ctx.emit({ type: "phase", phase: "waiting" });
          await ctx.emit({
            type: "tool.start",
            callId: call.id,
            name: call.name,
            input: call.arguments,
          });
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
              ...(deps.spaceInstructions ? { spaceInstructions: deps.spaceInstructions } : {}),
            },
            call,
            {
              thread,
              lease: input.lease,
              agentSlug: built.agentSlug,
              workBinding: currentTurn.workId
                ? { workId: currentTurn.workId, draftId: currentTurn.draftId }
                : built.workBinding,
              continuesInRun: thread.kind !== "subagent",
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
              held,
              ...(built.resolvedModel ? { model: built.resolvedModel } : {}),
            },
            wrappedBuiltins.get(call.id),
          );
          blockSeq = blockSeqRef.value;

          if (dispatched.kind === "cancelled" || isCancelled()) return cancelled();
          await ctx.emit({
            type: "tool.end",
            callId: call.id,
            name: call.name,
            isError: dispatched.kind === "completed" && isErrorResult(dispatched.block),
          });
          batchOutcomes.push(dispatched);
          const changedTo =
            dispatched.kind === "completed" ? dispatched.metadata?.targetChangedTo : undefined;
          if (typeof changedTo === "string") retargetedTo = changedTo;
        }
        const batchDisposition = reduceToolBatch(batchOutcomes);
        if (isCancelled()) return cancelled();

        if (batchDisposition.kind === "end") {
          // An ask ends the run; its answer resumes through run start, which pins the live target.
          if (batchDisposition.cause === "asked") {
            await closeRun({ kind: "asked", askId: batchDisposition.askId });
            return { kind: "suspend", outcome: undefined };
          }
          pendingCompletion = { cause: completeTerminal(result), compactIfWarned: false };
        } else if (retargetedTo !== null) {
          retargetPending = true;
        }
        return { kind: "continue" };
      } finally {
        reply.clear();
      }
    },
  };

  async function drive(): Promise<Turn> {
    for (;;) {
      try {
        if (terminalControl || runnerHandoff) return currentTurn;
        await runAgentLoop(loop);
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
          await closeRun(abortTerminal(input.signal));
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
              await closeRun(abortTerminal(input.signal));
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
          await closeRun(
            errorTerminal(err instanceof Error ? err.message : String(err), "execution_error"),
          );
        }
      }
      return currentTurn;
    }
  }

  const finished = await drive();
  if (runnerHandoff) return runnerHandoff;
  const ended = runEnded(finished, yielded);
  if (ended) await events.emit(ended);
  return { kind: "completed", turn: finished };
}

function runEnded(turn: Turn, yielded: boolean): RuntimeEvent | null {
  switch (turn.status) {
    case "complete":
      return yielded
        ? { type: "run.ended", status: "suspended" }
        : { type: "run.ended", status: "ok", finishReason: turn.finishReason };
    case "awaiting_answer":
      return { type: "run.ended", status: "suspended" };
    case "cancelled":
      return { type: "run.ended", status: "cancelled" };
    case "error":
      return {
        type: "run.ended",
        status: "error",
        error: { code: "execution_error", message: turn.error ?? "Run failed" },
      };
    default:
      return null;
  }
}

function isErrorResult(block: Block): boolean {
  const content = block.content;
  return (
    typeof content === "object" &&
    content !== null &&
    !Array.isArray(content) &&
    content.isError === true
  );
}
