import type { Block, Thread, Turn } from "@meridian/contracts/threads";
import { emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import { CompactionMetadataCodec } from "../../../threads/index.js";
import type { SummaryOutcome, SummaryResponse } from "../../ports/conversation-summarizer.js";
import { previousAttemptRejectedAsTooLarge } from "../../summary/summary-path.js";
import type { DeliveryBoundary, DeliveryBoundarySelection } from "../delivery/runtime-delivery.js";
import type { OrchestratorDeps } from "../lifecycle/orchestrator.js";
import {
  deriveTurnRoute,
  summaryFundingForRoute,
  type TurnPayer,
} from "../lifecycle/runner-selection.js";
import type { PersistenceDeps } from "../persistence.js";
import { turnContextMessages } from "../prompt/context-builder.js";
import type { InboxDrain } from "../prompt/inbox-context.js";
import { prepareRequestContext } from "../prompt/request-preparation.js";
import { applyPersistedBake, threadModelId } from "../prompt/turn-context-assembly.js";
import type { RunLoopInput } from "../run-turn-port.js";
import { changedDocumentUris } from "./compaction-revisions.js";
import {
  completeCompactionCurrent,
  type PreparedCompaction,
  prepareCompactionContext,
  prepareCompactionSuccessor,
} from "./compaction-successor.js";
import {
  type CompactionDecision,
  CompactionFailureError,
  CompactionPreparationError,
} from "./decision.js";
import { projectActiveHistory, projectCompactedHistory } from "./index.js";

export async function executeCompaction({
  deps,
  input,
  thread,
  currentTurn,
  payer,
  allTurns,
  allBlocks,
  boundary,
  decision,
  recordResponses,
  settleResponses,
}: {
  deps: OrchestratorDeps;
  input: RunLoopInput;
  thread: Thread;
  currentTurn: Turn;
  payer: TurnPayer;
  allTurns: Turn[];
  allBlocks: Block[];
  boundary: DeliveryBoundary;
  decision: Extract<CompactionDecision, { kind: "compact" }>;
  recordResponses: (rows: SummaryResponse[], summarizer: SummaryOutcome["summarizer"]) => void;
  settleResponses: (rows: SummaryResponse[]) => Promise<void>;
}) {
  const projection = projectActiveHistory(allTurns, allBlocks, thread);
  const [changed, modelId] = await Promise.all([
    changedDocumentUris({
      threadId: input.threadId,
      projection,
      policies: (name) => deps.toolRegistry.getRegistration(name)?.documentText,
      revisions: deps.documentRevisions,
    }),
    threadModelId({
      thread,
      agentRevisions: deps.agentRevisions,
      agentCatalog: deps.agentCatalog,
      gateway: deps.gateway,
    }),
  ]);
  const compactionRoute = deriveTurnRoute(payer, modelId, deps.modelMaker);
  // Recheck the execution's owned lease after preparation; a remote Stop may have handed back a message
  const owned = await deps.runClaim.readOwned(input.lease);
  if (!owned || owned.cancelRequested) throw new CompactionCancelledError();
  let summary: SummaryOutcome;
  try {
    input.signal?.throwIfAborted();
    const summaryFunding = summaryFundingForRoute(compactionRoute);
    summary =
      decision.plan.outcome !== "planned" || decision.refusal
        ? {
            kind: "failed",
            error: new CompactionPreparationError(decision.refusal ?? "compaction_failed"),
            modelResponses: [],
            summarizer: { path: "rolling", segments: 0 },
          }
        : await deps.summarizer.summarize({
            owner: {
              userId: thread.userId,
              rootThreadId: thread.rootThreadId,
              threadId: input.threadId,
              turnId: currentTurn.id,
            },
            async beforeDispatch() {
              const current = await deps.runClaim.readOwned(input.lease);
              if (!current || current.cancelRequested) throw new CompactionCancelledError();
            },
            source: { threadId: input.threadId },
            instruction: "compaction",
            writerInstructions: decision.instructions,
            changedDocuments: changed,
            requestInHand: decision.requestInHand,
            funding: summaryFunding,
            knownTooLarge:
              decision.knownTooLarge ??
              previousAttemptRejectedAsTooLarge(allTurns, currentTurn.id, "compaction"),
            retainedMessages: decision.plan.retainedSuffix.flatMap(({ turn, blocks }) =>
              turnContextMessages(
                turn,
                projection.blocks.filter(
                  (block) =>
                    block.turnId === turn.id &&
                    blocks.some((retained) => retained.sequence === block.sequence),
                ),
              ),
            ),
            projection: projectCompactedHistory(projection, decision.plan),
            signal: input.signal ?? new AbortController().signal,
          });
  } catch (error) {
    if (!input.signal?.aborted)
      emitEvent(deps.eventSink, {
        level: "error",
        source: "runtime.compaction",
        name: "summarizer.threw",
        correlation: { threadId: input.threadId, turnId: currentTurn.id },
        payload: unknownToEventPayload(error),
      });
    summary = {
      kind: input.signal?.aborted ? "cancelled" : "failed",
      error,
      modelResponses: [],
      summarizer: { path: "rolling", segments: 0 },
    };
  }
  if (!decision.refusal) recordResponses(summary.modelResponses, summary.summarizer);
  input.signal?.throwIfAborted();
  if (summary.kind === "failed" && summary.error instanceof CompactionCancelledError)
    throw summary.error;
  const outcome = summary;
  const complete = (prepared: PreparedCompaction | undefined, failure: unknown) =>
    completeCompactionCurrent({
      deps,
      threadId: input.threadId,
      placeholder: currentTurn,
      prepared,
      failure,
      settleResponses: () => settleResponses(outcome.modelResponses),
    });
  const successorBoundary = {
    ...boundary,
    current: { kind: "placeholder" as const, complete },
    prepareCurrent: () =>
      prepareCompactionSuccessor({
        deps,
        input,
        thread,
        placeholder: currentTurn,
        payer,
        allTurns,
        allBlocks,
        decision,
        outcome,
        projection,
      }),
    prepareNextContext: async (
      drain: InboxDrain,
      prepared: PreparedCompaction | undefined,
      selection: DeliveryBoundarySelection,
    ) => {
      if (prepared?.kind === "failed" && decision.trigger === "auto")
        throw new CompactionFailureError(prepared.failure);
      if (prepared?.kind === "usable") {
        const next = await prepareCompactionContext(drain, prepared, selection);
        const successorRoute = deriveTurnRoute(
          payer,
          next.context.resolvedModel?.id ?? next.context.generateRequest.model,
          deps.modelMaker,
        );
        return { ...next, payer, route: successorRoute };
      }
      const completed = { ...currentTurn, status: "error" as const };
      const next = await prepareRequestContext({
        deps,
        thread,
        threadId: input.threadId,
        referenceTurnId: currentTurn.id,
        currentTurnId: currentTurn.id,
        turns: [
          ...allTurns.map((turn) => (turn.id === currentTurn.id ? completed : turn)),
          ...drain.turns,
        ],
        blocks: [...allBlocks, ...drain.blocks],
        payer,
        baseTools: input.tools ?? deps.toolExecutor.getDefinitions?.(),
        readReferences: false,
        skipCompaction: true,
        pinnedRequestTurnIds: new Set(selection.outstanding.map((row) => row.id)),
        signal: input.signal,
      });
      const successorRoute = deriveTurnRoute(
        payer,
        next.assembled.resolvedModel?.id ?? next.assembled.generateRequest.model,
        deps.modelMaker,
      );
      return {
        events: next.events,
        turns: next.turns,
        blocks: next.blocks,
        requiresSplit: true,
        context: next.assembled,
        payer,
        route: successorRoute,
        compaction: next.compaction,
      };
    },
  };
  const successor = await deps.delivery.advanceBoundary(successorBoundary);
  if (successor.context && successor.completed?.promptBakeId) {
    const bake = await deps.repos.promptBakes.findById(successor.completed.promptBakeId);
    if (!bake) throw new Error(`Missing compaction bake: ${successor.completed.promptBakeId}`);
    applyPersistedBake(successor.context, bake);
  }
  return { successor };
}

export class CompactionCancelledError extends Error {
  constructor() {
    super("Compaction cancelled before summarization");
    this.name = "CompactionCancelledError";
  }
}

export async function recordCompactionSummary(
  deps: PersistenceDeps,
  turn: Turn,
  summarizer: SummaryOutcome["summarizer"],
): Promise<void> {
  await deps.repos.turns.updateStatus(turn.id, {
    status: turn.status,
    metadata: { ...CompactionMetadataCodec.parse(turn.metadata), summarizer },
  });
}
