import { createReplyMutations } from "@meridian/agent-edit/integration";
import type { ToolPolicy } from "@meridian/contracts/agents";
import { meridianErrorFromGateway } from "@meridian/contracts/errors";
import type { ProjectId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { TreeBudget } from "@meridian/contracts/spawn";
import type { Block, OrchestratorEvent, Thread, Turn } from "@meridian/contracts/threads";
import type { ThreadWorkBinding } from "@meridian/contracts/works";
import type { GenerateRequest, GenerateResult } from "@meridian-flow/runtime/gateway";
import { emitEvent, unknownToEventPayload } from "../../observability/index.js";
import { readThreadActivity, ThreadConversationContextError } from "../../threads/index.js";
import { MediaResolutionError } from "../ports/media-resolver.js";
import { appendSubagentActivityForToolChangeBestEffort } from "../spawn/activity-event.js";
import { admitRun } from "../spawn/run-admission.js";
import { readActivatedSkillSlugs } from "./activated-skills.js";
import { loadUserSkillBody } from "./available-skills.js";
import { localBlockFromEvent } from "./block-helpers.js";
import {
  type createSkillBodyPreparation,
  prepareReferenceReads,
  prepareSkillBodies,
} from "./boundary-preparation.js";
import type { CompactionDecision, ForcedCompactionDecision } from "./compaction/decision.js";
import { isScratchCall, type NotesContinuation } from "./compaction/notes-step.js";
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
import { missingToolRefusal } from "./permissions/index.js";
import type { ThreadPhase } from "./ports.js";
import {
  createPrefixCacheStateService,
  linkWindowSeconds,
  type PrefixCacheState,
} from "./prefix-cache-state.js";
import { recordReferenceEvidence } from "./reference-context.js";
import { prepareRequestContext } from "./request-preparation.js";
import {
  persistModelResponse,
  persistToolOutcome,
  settleCancelledResponse,
} from "./request-settlement.js";
import { errorTerminal, RequestPreparationError } from "./run-failure.js";
import type { RunLoopInput } from "./run-turn-port.js";
import { settleSummaryResponses } from "./settle-summary-responses.js";
import { mapStreamEvent } from "./streaming.js";
import { dispatchToolCall, reduceToolBatch, type ToolDispatchOutcome } from "./tool-dispatch.js";
import { createTurnAccounting } from "./turn-accounting.js";
import type { AssembledNextTurnContext } from "./turn-context-assembly.js";

type BuiltGenerateRequest = {
  workBinding?: ThreadWorkBinding;
  request: GenerateRequest;
  agentSlug: string | null;
  thread: Thread;
  resolvedModel: AssembledNextTurnContext["resolvedModel"];
  policy: ToolPolicy;
};

function buildGenerateRequestFromAssembled(input: {
  assembled: AssembledNextTurnContext;
  runInput: RunLoopInput;
  gatewaySignal?: AbortSignal;
}): BuiltGenerateRequest {
  const { assembled } = input;
  return {
    thread: assembled.thread,
    workBinding: assembled.workBinding,
    agentSlug: assembled.agentSlug,
    resolvedModel: assembled.resolvedModel,
    policy: assembled.policy,
    request: {
      ...assembled.generateRequest,
      signal: input.gatewaySignal ?? input.runInput.signal,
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
  initialContinuation,
  initialExecutionAdmitted,
  carriedReservedFor: initialCarriedReservedFor,
  treeBudget,
  skillBodies,
}: {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  reservedTurn: Turn;
  initialTurns: Turn[];
  inheritedBlocks: Block[];
  initialContext: AssembledNextTurnContext | undefined;
  initialCompaction: CompactionDecision;
  initialContinuation: NotesContinuation;
  initialExecutionAdmitted: boolean;
  carriedReservedFor: readonly string[];
  treeBudget: TreeBudget;
  skillBodies: ReturnType<typeof createSkillBodyPreparation>;
}): Promise<Turn> {
  const { gateway, repos, eventWriter } = deps;
  const eventSink = deps.eventSink;
  const turnAccounting = createTurnAccounting({
    billingUsage: deps.billingUsage,
    rateSource: deps.rateSource,
  });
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
  let continuation = initialContinuation;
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
    await settleSummaryResponses({ deps, thread, rows, accounting: turnAccounting, treeBudget });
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
  let pendingCompletion: TerminalCause | undefined;
  let forcedCompaction: ForcedCompactionDecision | undefined;
  let retriedContextOverflow = false;

  function boundaryInput(forcedDecision?: ForcedCompactionDecision): DeliveryBoundary {
    return {
      lease: input.lease,
      currentTurn: currentTurn,
      ...(preferredSuccessorTurnId ? { preferredSuccessorTurnId } : {}),
      ...(carriedReservedFor.length > 0
        ? { carriedReservedForUserTurnIds: carriedReservedFor }
        : {}),
      current: { kind: "assistant" },
      continueTask:
        continuingTask || currentTurn.role === "assistant" || !!preferredSuccessorTurnId,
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
          executionSelector = turn.id;
        }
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
      prepareAdoptedTurn: async (turn, blocks) => {
        const withReferences = await prepareReferenceReads({
          deps,
          thread,
          threadId: input.threadId,
          userTurnId: turn.id,
          assistantTurnId: currentTurn.id,
          blocks,
          credited,
          signal: input.signal,
        });
        const skillBody = await prepareSkillBodies({
          deps,
          threadId: input.threadId,
          invokingTurnId: turn.id,
          existingTurns: [...allTurns, turn],
          slugs: readActivatedSkillSlugs(turn),
          loadSkillBodies,
        });
        return {
          blocks: withReferences.blocks,
          events: withReferences.events,
          evidence: withReferences.evidence,
          extraTurns:
            skillBody.kind === "created"
              ? [{ turn: skillBody.turn, blocks: [skillBody.block] }]
              : skillBody.kind === "existing"
                ? [{ turn: skillBody.turn, blocks: [] }]
                : [],
        };
      },
      prepareNextContext: async (drain, _current, selection) => {
        if (
          !forcedDecision &&
          preparedContext &&
          continuation.kind !== "compaction_due" &&
          drain.turns.length === 0 &&
          drain.blocks.length === 0
        ) {
          return { events: [], turns: [], blocks: [], requiresSplit: false };
        }
        const leaf = drain.turns.at(-1) ?? allTurns.at(-1);
        const deferredSkillBody = await skillBodies.prepare({
          deps,
          thread,
          threadId: thread.id,
          invokingTurnId: leaf?.id ?? null,
          invokingTurnPosition: leaf?.position ?? null,
        });
        const latestUserTurn =
          [...drain.turns].reverse().find((turn) => turn.role === "user") ??
          [...allTurns].reverse().find((turn) => turn.role === "user");
        const skillEvents: OrchestratorEvent[] = deferredSkillBody
          ? [
              { type: "turn.created", turn: deferredSkillBody.turn },
              { type: "block.upserted", block: deferredSkillBody.block },
            ]
          : [];
        const skillTurns = deferredSkillBody ? [deferredSkillBody.turn] : [];
        const skillBlocks = deferredSkillBody ? [localBlockFromEvent(deferredSkillBody.block)] : [];
        const prepared = await prepareRequestContext({
          deps,
          thread,
          threadId: input.threadId,
          referenceTurnId: latestUserTurn?.id ?? currentTurn.id,
          currentTurnId: currentTurn.id,
          turns: [...allTurns, ...drain.turns, ...skillTurns],
          blocks: [...allBlocks, ...drain.blocks, ...skillBlocks],
          baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
          readReferences: false,
          continuation,
          remainingIterations: treeBudget.maxTotalTurns - treeBudget.spent.totalTurns,
          signal: input.signal,
          forcedDecision,
          pinnedRequestTurnIds: new Set(selection.outstanding.map((row) => row.id)),
        });
        return {
          events: [...skillEvents, ...prepared.events],
          turns: [...skillTurns, ...prepared.turns],
          blocks: [...skillBlocks, ...prepared.blocks],
          requiresSplit: skillEvents.length + prepared.events.length > 0,
          compaction: prepared.compaction,
          context: { assembled: prepared.assembled, continuation: prepared.continuation },
        };
      },
    };
  }
  async function acceptBoundary(
    result: AdoptedBatch<unknown>,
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
    skillBodies.committed(result.drain.turns);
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
    if (result.compaction && currentTurn.role === "assistant") continuingTask = true;
    if (result.split) {
      const next = result.next;
      allTurns.push(next);
      currentTurn = next;
      if (next.role === "assistant") carriedReservedFor = [];
      input.onCurrentTurnChanged?.({
        id: next.id,
        kind: currentTurnKind(next),
      });
    }
    if (result.preparationFailure !== undefined) {
      throw new RequestPreparationError(result.preparationFailure);
    }
    if (result.context) {
      preparedContext = result.context.assembled;
      thread = preparedContext.thread;
      continuation = result.context.continuation;
    }
    if (result.compaction) return compact(result.compaction);
    return result.drain;
  }

  async function compact(decision: Extract<CompactionDecision, { kind: "compact" }>) {
    continuation = { kind: "ordinary" };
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

  async function exitRun(continueOnPending: boolean, cause: TerminalCause): Promise<boolean> {
    if (continueOnPending && cause.kind === "success") {
      pendingCompletion = cause;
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

  const loadSkillBodies = (slugs: readonly string[]) =>
    Promise.all(
      slugs.map((slug) =>
        loadUserSkillBody({
          thread,
          slug,
          agentRevisions: deps.agentRevisions,
          agentCatalog: deps.agentCatalog,
        }),
      ),
    );

  for (;;) {
    try {
      if (terminalControl) return currentTurn;
      let leaseCancelled = false;
      const isCancelled = () => (input.signal?.aborted ?? false) || leaseCancelled;

      async function iterate(): Promise<boolean> {
        if (
          yieldRequested ||
          (!queuedDrain &&
            currentTurn.role === "assistant" &&
            (await deps.delivery.yieldsAtBoundary(input.threadId)))
        )
          return yieldExit();

        const status = await deps.runClaim.read(input.threadId);
        if (status.kind === "awake" && status.cancelRequested) leaseCancelled = true;
        if (isCancelled()) {
          return cancelExit();
        }

        const completion = pendingCompletion;
        pendingCompletion = undefined;
        if (completion) {
          const closed = await deps.delivery.close({
            lease: input.lease,
            turnId: currentTurn.id,
            cause: completion,
            localCancellation: () => (isCancelled() ? abortTerminal() : null),
            settleSummaryResponses: () => settlePendingSummary(),
            continueOnPending: true,
          });
          if (closed.kind === "completed") {
            currentTurn = closed.completion.turn;
            return false;
          }
        }

        const eligibilityError = await turnAccounting.assertContinuationEligibility(
          treeBudget.maxTotalTurns - treeBudget.spent.totalTurns,
          treeBudget,
          thread,
        );
        if (eligibilityError) return exitRun(false, errorTerminal(eligibilityError));

        const gatewayAbort = new AbortController();
        let cancelRequested = isCancelled();
        if (input.signal) {
          input.signal.addEventListener(
            "abort",
            () => {
              cancelRequested = true;
              gatewayAbort.abort(input.signal?.reason);
            },
            { once: true },
          );
        }

        const boundaryTurnId = currentTurn.id;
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
          const adopted = await deps.delivery.splitAndContinue(boundaryInput(forcedCompaction));
          forcedCompaction = undefined;
          if (completion && !adopted.split) return exitRun(false, completion);
          drain = await acceptBoundary(adopted);
        }

        queuedDrain = undefined;
        if (terminalControl) return false;
        if (yieldRequested) return yieldExit();
        const acceptedStatus = await deps.runClaim.read(input.threadId);
        if (acceptedStatus.kind === "awake" && acceptedStatus.cancelRequested)
          leaseCancelled = true;
        if (isCancelled()) return cancelExit();
        if (currentTurn.id !== boundaryTurnId) {
          const budgetError = await turnAccounting.assertPreIterationBudget(treeBudget, thread);
          if (budgetError) return exitRun(false, errorTerminal(budgetError));
        }

        if (!preparedContext)
          throw new Error("Request context must be prepared before assistant generation");
        const built = buildGenerateRequestFromAssembled({
          assembled: preparedContext,
          runInput: input,
          gatewaySignal: gatewayAbort.signal,
        });
        const usableWindowTokens = preparedContext.compactionUsableWindowTokens;
        const requestCreditedIds = preparedContext.creditedBlockIds;
        preparedContext = undefined;
        credited.reset(requestCreditedIds);
        const planningBlockIds = credited.ids();
        thread = built.thread;
        const request = built.request;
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
            ...(requestCarriesMediaLink(request)
              ? {
                  mediaLinkWindowSeconds: linkWindowSeconds(
                    built.resolvedModel,
                    thread.kind,
                    deps.mediaLinkWindowSeconds,
                  ),
                }
              : {}),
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
        let result: GenerateResult | undefined;
        const partialToolCalls = new Map<
          string,
          { toolName: string; arguments: string; targetRecorded: boolean }
        >();
        iteration += 1;
        turnAccounting.recordIterationSpend(treeBudget);
        const deltaJournal = createDeltaJournal({
          threadId: input.threadId,
          appendEvents: (threadId, events) => eventWriter.appendEvents(threadId, events),
          eventSink,
          scope: "model_request",
        });
        let streamFailure: { cause: unknown } | undefined;
        try {
          for await (const event of gateway.stream(request)) {
            if (isCancelled()) {
              cancelRequested = true;
            }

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
            if (event.type === "end") {
              result = event.result;
            }
            if (event.type === "error") {
              if (cancelRequested) {
                break;
              }
              if (event.code === "context_overflow") {
                if (event.result) {
                  const paid = await persistModelResponse({
                    deps,
                    runInput: input,
                    thread,
                    currentTurn,
                    result: { ...event.result, content: [], toolCalls: [], finishReason: "error" },
                    requestMessageCount: request.messages.length,
                    predictedCacheState,
                    treeBudget,
                    turnAccounting,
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
                continuation = { kind: "ordinary" };
                retriedContextOverflow = true;
                if (usableWindowTokens === null)
                  throw new Error("Context overflow requires a resolved model");
                forcedCompaction = {
                  kind: "compact",
                  trigger: "auto",
                  knownTooLarge: true,
                  fitLimitTokens: usableWindowTokens,
                };
                return true;
              }
              return exitRun(false, {
                kind: "failed",
                reason: event.code,
                error: meridianErrorFromGateway(event.code, event.message, event.retryable),
                ...(event.providerError ? { providerError: event.providerError } : {}),
              });
            }
          }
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

        if (cancelRequested) {
          const settled = await settleCancelledResponse({
            deps,
            runInput: input,
            thread,
            currentTurn,
            treeBudget,
            turnAccounting,
            blockSeq: allBlocks.filter((b) => (b.turnId as string) === (currentTurn.id as string))
              .length,
            allBlocks,
            result,
            requestMessageCount: request.messages.length,
            predictedCacheState,
          });

          currentTurn = settled;
          return exitRun(false, abortTerminal());
        }

        if (!result) {
          return exitRun(false, errorTerminal("Stream ended without result"));
        }

        let blockSeq = allBlocks.filter(
          (b) => (b.turnId as string) === (currentTurn.id as string),
        ).length;
        const persistedResponse = await persistModelResponse({
          deps,
          runInput: input,
          thread,
          currentTurn,
          result,
          requestMessageCount: request.messages.length,
          predictedCacheState,
          treeBudget,
          turnAccounting,
          blockSeq,
          inboxAckIds,
        });
        currentTurn = persistedResponse.updatedTurn;
        blockSeq = persistedResponse.nextBlockSeq;
        const responseId = persistedResponse.responseId;
        const toolCallsFromResult = persistedResponse.toolCalls;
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

            const batchOutcomes: ToolDispatchOutcome[] = [];
            for (const call of toolCallsFromResult) {
              if (isCancelled()) {
                return cancelExit();
              }

              if (continuation.kind === "notes") {
                if (!isScratchCall(call)) {
                  const held = await persistToolOutcome({
                    deps,
                    lease: input.lease,
                    threadId: input.threadId,
                    turn: currentTurn,
                    call,
                    outcome: { kind: "notes_held" },
                    blockSeq,
                  });
                  blockSeq = held.nextBlockSeq;
                  allBlocks.push(held.block);
                  continue;
                }
              }

              if (!built.policy.has(call.name)) {
                const ownName = built.policy.has("mcp_call")
                  ? await deps.connections?.ownNameRefusal(thread, call.name)
                  : null;
                const persistedRejection = await persistToolOutcome({
                  deps,
                  lease: input.lease,
                  threadId: input.threadId,
                  turn: currentTurn,
                  call,
                  outcome: {
                    kind: "permission_denied",
                    reason: ownName ?? missingToolRefusal(call.name),
                  },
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
                  treeBudget,
                  blockSeqRef,
                  allTurns,
                  planningBlockIds,
                  credited,
                  replyMutations: reply,
                  ...(built.resolvedModel ? { model: built.resolvedModel } : {}),
                },
              );
              blockSeq = blockSeqRef.value;

              if (dispatched.kind === "cancelled" || isCancelled()) return cancelExit();
              batchOutcomes.push(dispatched);
            }
            const batchDisposition = reduceToolBatch(batchOutcomes);
            if (isCancelled()) {
              return cancelExit();
            }
            if (continuation.kind === "notes") return true;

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

        if (continuation.kind === "notes") {
          continuation = { kind: "compaction_due" };
          return true;
        }
        return exitRun(true, completeTerminal(result));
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
          const latest = await deps.runClaim.read(input.threadId).catch(() => null);
          if (input.signal?.aborted || (latest?.kind === "awake" && latest.cancelRequested)) {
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
