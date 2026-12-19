import type { MeridianError } from "@meridian/contracts/errors";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { AiProviderId } from "@meridian/contracts/providers";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SavedExecutionReport } from "@meridian/contracts/spawn";
import {
  type Block,
  blockPlainText,
  type ExternalSessionRef,
  type FinishReason,
  isTerminalTurnStatus,
  type OrchestratorEvent,
  type ProviderErrorResponse,
  type ThreadKind,
  type Turn,
} from "@meridian/contracts/threads";
import {
  CompactionFailureOutcomeCodec,
  CompactionFailureReasonCodec,
  compactionFailureMetadata,
  isOnActiveLineage,
  type LiveEventWriter,
  replyFailureMetadata,
  type ThreadRepositories,
  threadAsk,
  toIsoString,
  turnFailedCopy,
} from "../../../threads/index.js";
import { askSettlement, resolveAskReply } from "../../asks/ask-settlement.js";
import type { ToolRegistry } from "../../tools/types.js";
import { compactionFailureMeridianError } from "../compaction/decision.js";
import { withClaudeSessionStart } from "../lifecycle/runner-selection.js";
import { persistAndAppendEvents } from "../persistence.js";

export type TerminalCause =
  | {
      kind: "success";
      finishReason: FinishReason | null;
      externalSessionRef?: ExternalSessionRef;
      /** Hosted Claude: the first turn its session saw in full (see `withClaudeSessionStart`). */
      sessionStartTurnId?: TurnId;
    }
  | { kind: "asked"; askId: string; externalSessionRef?: ExternalSessionRef }
  | {
      kind: "failed";
      reason: string;
      error: MeridianError | string;
      providerError?: ProviderErrorResponse;
      byoProvider?: AiProviderId;
    }
  | { kind: "cancelled"; reason: string };

export type FinalizedExecution = {
  turn: Turn;
  events: OrchestratorEvent[];
  report: SavedExecutionReport | null;
};

function publicText(blocks: Block[], finalResponseId: string | null, interrupted: boolean): string {
  const text = blocks.filter((block) => block.blockType === "text");
  const responseId = interrupted ? (text.at(-1)?.responseId ?? null) : finalResponseId;
  return text
    .filter((block) => block.responseId === responseId)
    .map((block) => blockPlainText(block.blockType, block.content) ?? "")
    .join("");
}

async function resolveReportContent(
  input: {
    turnId: TurnId;
    responseId: string | null;
    interrupted: boolean;
    capture: SavedExecutionReport["capture"];
    empty: boolean;
  },
  deps: Pick<ThreadRepositories, "blocks">,
) {
  if (input.empty) return { source: "empty" as const, summary: "", artifacts: null };

  const text = input.capture
    ? ""
    : publicText(await deps.blocks.listByTurn(input.turnId), input.responseId, input.interrupted);
  return {
    source: input.capture
      ? ("return_result" as const)
      : text
        ? ("final_assistant" as const)
        : ("empty" as const),
    summary: input.capture?.summary ?? text,
    ...(input.capture?.payload === undefined ? {} : { payload: input.capture.payload }),
    artifacts: input.capture?.artifacts ?? null,
  };
}

function turnEvent(turn: Turn, cause: TerminalCause): OrchestratorEvent {
  if (cause.kind === "success" || cause.kind === "asked") return { type: "turn.completed", turn };
  if (cause.kind === "cancelled") return { type: "turn.cancelled", turn };
  if (turn.role === "compaction") {
    return {
      type: "turn.error",
      turn,
      error: compactionFailureMeridianError(
        compactionFailureForFinalizer(cause),
        typeof cause.error === "string" ? cause.error : cause.error.message,
      ),
    };
  }
  const error =
    typeof cause.error === "string"
      ? meridianErrorFromSystem("runtime_error", cause.error)
      : cause.error;
  const existingDetails = error.details;
  return {
    type: "turn.error",
    turn,
    error: {
      ...error,
      details: {
        ...(existingDetails &&
        typeof existingDetails === "object" &&
        !Array.isArray(existingDetails)
          ? existingDetails
          : existingDetails === undefined
            ? {}
            : { errorDetails: existingDetails }),
        reason: cause.reason,
      },
    },
  };
}

function compactionFailureForFinalizer(cause: Extract<TerminalCause, { kind: "failed" }>) {
  if (cause.reason === "orphaned" || cause.reason === "shutdown")
    return { reason: "interrupted" as const, phase: "recovery" as const };
  if (typeof cause.error !== "string") {
    const details = CompactionFailureOutcomeCodec.safeParse(cause.error.details);
    if (details.success) return details.data;
  }
  const reason = CompactionFailureReasonCodec.safeParse(cause.reason);
  return {
    reason: reason.success ? reason.data : ("compaction_failed" as const),
    phase: "delivery" as const,
  };
}

export type GenerationCompletedEvent = {
  userId: string;
  threadKind: ThreadKind;
  outcome: "succeeded" | "cancelled" | "failed";
  model: string | null;
  provider: string | null;
  responseCount: number;
  costMillicredits: number;
};

export async function finalizeExecution(
  deps: {
    repos: Pick<
      ThreadRepositories,
      | "promptBakes"
      | "asks"
      | "threads"
      | "turns"
      | "blocks"
      | "mediaInclusions"
      | "modelResponses"
      | "transaction"
      | "executionReports"
      | "runTurnStartTransition"
    >;
    eventWriter: LiveEventWriter;
    toolRegistry?: Pick<ToolRegistry, "getRegistration">;
    recoverCommands(threadId: ThreadId, turn: Turn): Promise<void>;
    onGenerationCompleted?(event: GenerationCompletedEvent): void;
  },
  input: {
    threadId: ThreadId;
    turnId: TurnId;
    reportContent?: "empty";
    hasWriterReply?: boolean;
    leaseCancelRequested?: boolean;
    cause: TerminalCause;
  },
): Promise<FinalizedExecution> {
  let report: SavedExecutionReport | null = null;
  const telemetry: {
    settled: { userId: string; threadKind: ThreadKind; cause: TerminalCause } | null;
    generation: GenerationCompletedEvent | null;
  } = { settled: null, generation: null };
  const persisted = await persistAndAppendEvents(
    deps,
    input.threadId,
    async () => {
      telemetry.settled = null;
      const turn = await deps.repos.turns.findById(input.turnId);
      if (
        !turn ||
        turn.threadId !== input.threadId ||
        (turn.role !== "assistant" &&
          !(turn.role === "compaction" && input.cause.kind !== "success"))
      ) {
        throw new Error("Terminal turn is unavailable");
      }
      const ancestorReport = await deps.repos.executionReports.findByTurn(
        input.threadId,
        input.turnId,
      );
      const existingReport =
        turn.role === "compaction" && ancestorReport?.outcome !== null ? null : ancestorReport;
      // Lock thread before asks everywhere, matching lockThreadAsRuntime's lock order
      const thread = await deps.repos.threads.lockByIdIncludingDeleted(input.threadId);
      const liveAsk = await deps.repos.asks.findLiveByTurnForUpdate(input.turnId);
      if (thread?.kind === "subagent" && !existingReport && turn.role === "assistant") {
        throw new Error("Subagent execution was not admitted");
      }
      if (isTerminalTurnStatus(turn.status)) {
        if (existingReport && existingReport.outcome === null)
          throw new Error("Terminal child turn is missing its report outcome");
        report = existingReport;
        if (liveAsk) {
          const cancelled = await deps.repos.asks.resolveLive({
            id: liveAsk.id,
            status: "cancelled",
            resolution: { kind: "cancelled" },
            resolvedAt: new Date(),
          });
          return {
            result: turn,
            events: cancelled ? [{ type: "ask.updated" as const, ask: threadAsk(cancelled) }] : [],
          };
        }
        return { result: turn, events: [] };
      }
      if (turn.role === "assistant") await deps.recoverCommands(input.threadId, turn);
      const askedCause = input.cause.kind === "asked" ? input.cause : null;
      const publishAsk =
        askedCause !== null &&
        thread !== null &&
        !thread.deletedAt &&
        !input.leaseCancelRequested &&
        (await isOnActiveLineage(
          { threads: deps.repos.threads, turns: deps.repos.turns },
          thread,
          input.turnId,
        ));
      const effectiveCause: TerminalCause =
        input.cause.kind === "asked" && !publishAsk
          ? {
              kind: "cancelled",
              reason: input.leaseCancelRequested ? "cancelled" : "thread_unavailable",
            }
          : input.cause;
      if (turn.role === "assistant" && thread)
        telemetry.settled = {
          userId: thread.userId,
          threadKind: thread.kind,
          cause: effectiveCause,
        };
      const completedAt = toIsoString(new Date());
      const error = effectiveCause.kind === "failed" ? turnFailedCopy(turn) : null;
      const updated: Turn = {
        ...turn,
        ...(turn.role === "assistant" && effectiveCause.kind === "failed"
          ? {
              metadata: replyFailureMetadata(turn.metadata, {
                reason: effectiveCause.reason,
                ...(typeof effectiveCause.error === "string"
                  ? {}
                  : { retryable: effectiveCause.error.retryable }),
                ...(effectiveCause.providerError
                  ? { providerError: effectiveCause.providerError }
                  : {}),
                ...(effectiveCause.byoProvider ? { byoProvider: effectiveCause.byoProvider } : {}),
              }),
            }
          : {}),
        ...(effectiveCause.kind === "success" && effectiveCause.sessionStartTurnId
          ? {
              metadata: withClaudeSessionStart(turn.metadata, effectiveCause.sessionStartTurnId),
            }
          : {}),
        ...(turn.role === "compaction" && effectiveCause.kind === "failed"
          ? {
              metadata: compactionFailureMetadata(
                turn.metadata,
                compactionFailureForFinalizer(effectiveCause),
              ),
            }
          : {}),
        status:
          effectiveCause.kind === "success"
            ? "complete"
            : effectiveCause.kind === "asked"
              ? "awaiting_answer"
              : effectiveCause.kind === "cancelled"
                ? "cancelled"
                : "error",
        finishReason:
          effectiveCause.kind === "success"
            ? effectiveCause.finishReason
            : effectiveCause.kind === "failed"
              ? "error"
              : turn.finishReason,
        error,
        completedAt,
        ...((effectiveCause.kind === "success" || effectiveCause.kind === "asked") &&
        effectiveCause.externalSessionRef
          ? { externalSessionRef: effectiveCause.externalSessionRef }
          : {}),
      };
      let askEvent: OrchestratorEvent | null = null;
      if (publishAsk) {
        if (!askedCause) throw new Error("Ask publication lost its terminal cause");
        if (!liveAsk || liveAsk.id !== askedCause.askId)
          throw new Error(`Pending ask disappeared before settlement: ${askedCause.askId}`);
        if (input.hasWriterReply) {
          const settled = await resolveAskReply(deps.repos.asks, liveAsk);
          if (!settled)
            throw new Error(`Pending ask disappeared before settlement: ${askedCause.askId}`);
          const reply = await askSettlement(deps.repos.blocks, updated, settled);
          await deps.repos.threads.updateCost(input.threadId, "0", 1);
          return { result: reply.turn, events: reply.events };
        }
        const opened = await deps.repos.asks.openPending(askedCause.askId, input.turnId);
        if (!opened)
          throw new Error(`Pending ask disappeared before settlement: ${askedCause.askId}`);
        askEvent = { type: "ask.updated", ask: threadAsk(opened) };
      } else if (liveAsk) {
        await deps.repos.asks.resolveLive({
          id: liveAsk.id,
          status: "cancelled",
          resolution: { kind: "cancelled" },
          resolvedAt: new Date(),
        });
      }
      if (effectiveCause.kind === "success" || effectiveCause.kind === "asked") {
        await deps.repos.threads.updateCost(input.threadId, "0", 1);
      }
      return {
        result: updated,
        events: [turnEvent(updated, effectiveCause), ...(askEvent ? [askEvent] : [])],
      };
    },
    {
      async afterEvents(turn) {
        telemetry.generation = null;
        let turnResponses: Awaited<ReturnType<typeof deps.repos.modelResponses.listByTurn>> | null =
          null;
        const ended = telemetry.settled;
        if (ended && deps.onGenerationCompleted) {
          turnResponses = await deps.repos.modelResponses.listByTurn(turn.id);
          const turnCost = turnResponses.reduce(
            (sum, row) => sum + BigInt(row.millicredits ?? "0"),
            0n,
          );
          const lastResponse = turnResponses.at(-1);
          telemetry.generation = {
            userId: ended.userId,
            threadKind: ended.threadKind,
            outcome:
              ended.cause.kind === "success" || ended.cause.kind === "asked"
                ? "succeeded"
                : ended.cause.kind === "cancelled"
                  ? "cancelled"
                  : "failed",
            model: lastResponse?.model ?? null,
            provider: lastResponse?.provider ?? null,
            responseCount: turnResponses.length,
            costMillicredits:
              turnCost > BigInt(Number.MAX_SAFE_INTEGER)
                ? Number.MAX_SAFE_INTEGER
                : Number(turnCost),
          };
        }
        const admitted = await deps.repos.executionReports.findByTurn(input.threadId, input.turnId);
        if (!admitted || (turn.role === "compaction" && admitted.outcome !== null)) return;
        if (admitted.outcome !== null) {
          report = admitted;
          return;
        }
        const capture = admitted.capture;
        const outcome =
          input.cause.kind === "success" || input.cause.kind === "asked"
            ? "succeeded"
            : input.cause.kind === "cancelled"
              ? "cancelled"
              : "failed";
        const responses = turnResponses ?? (await deps.repos.modelResponses.listByTurn(turn.id));
        const content = await resolveReportContent(
          {
            turnId: turn.id,
            responseId: responses.at(-1)?.id ?? null,
            interrupted: outcome !== "succeeded",
            capture,
            empty: input.reportContent === "empty",
          },
          deps.repos,
        );
        let cost = responses.reduce((sum, row) => sum + BigInt(row.millicredits ?? "0"), 0n);
        let ancestor = turn;
        while (ancestor.id !== admitted.executionTurnId) {
          const parent = ancestor.prevTurnId
            ? await deps.repos.turns.findById(ancestor.prevTurnId)
            : null;
          if (!parent || parent.threadId !== input.threadId)
            throw new Error("Execution terminal is outside its admitted turn chain");
          ancestor = parent;
          if (ancestor.role === "assistant" || ancestor.role === "compaction") {
            const priorResponses = await deps.repos.modelResponses.listByTurn(ancestor.id);
            cost += priorResponses.reduce((sum, row) => sum + BigInt(row.millicredits ?? "0"), 0n);
          }
        }
        if (cost > BigInt(Number.MAX_SAFE_INTEGER)) {
          throw new Error("Execution cost exceeds report numeric range");
        }
        report = await deps.repos.executionReports.finalizeOnce({
          childThreadId: input.threadId,
          executionTurnId: admitted.executionTurnId,
          terminalTurnId: turn.id as TurnId,
          outcome,
          reason:
            input.cause.kind === "failed" || input.cause.kind === "cancelled"
              ? input.cause.reason
              : null,
          ...content,
          costMillicredits: Number(cost),
        });
        if (admitted.origin === "spawn") {
          await deps.repos.threads.updateSpawnLifecycle(input.threadId, { spawnStatus: outcome });
        }
      },
    },
  );
  // Sent once the finalize has committed, so a rolled-back or retried attempt never counts.
  if (telemetry.generation) {
    try {
      deps.onGenerationCompleted?.(telemetry.generation);
    } catch {
      // Telemetry is best-effort and never fails execution finalization.
    }
  }
  return { turn: persisted.result, events: persisted.events, report };
}
