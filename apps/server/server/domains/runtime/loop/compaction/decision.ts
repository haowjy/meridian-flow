import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { SummaryRejectionReason } from "@meridian/contracts/runtime";
import type { Block, Turn } from "@meridian/contracts/threads";
import type { GenerateRequest, TokenizerFamily } from "@meridian-flow/runtime/gateway";
import {
  type CompactionFailureOutcome,
  type CompactionFailurePhase,
  type CompactionFailureReason,
  compactionFailedCopy,
  isCompactionSummaryTurn,
} from "../../../threads/index.js";
import { estimateRequestTokens } from "./estimate.js";
import { type CompactionPlan, planCompaction } from "./plan.js";
import { type ProjectedActiveHistory, projectCompactedHistory } from "./project.js";

export interface ForcedCompactionDecision {
  kind: "compact";
  trigger: "auto" | "manual";
  fitLimitTokens: number;
  knownTooLarge?: boolean;
}
export type CompactionDecision =
  | { kind: "generate" }
  | {
      kind: "compact";
      plan: CompactionPlan;
      controlMessageId?: string;
      instructions?: string;
      refusal?: "compaction_failed";
      requestInHand: GenerateRequest;
      trigger: "auto" | "manual";
      fitLimitTokens: number;
      tokensBefore: number;
      knownTooLarge?: boolean;
    }
  | { kind: "too_large"; plan: CompactionPlan };

export type { CompactionFailureOutcome, CompactionFailurePhase, CompactionFailureReason };

export class CompactionPreparationError extends Error {
  constructor(readonly reason: CompactionFailureReason) {
    super(compactionFailureDiagnosticMessage(reason));
  }
}

export class CompactionFailureError extends CompactionPreparationError {
  constructor(readonly outcome: CompactionFailureOutcome) {
    super(outcome.reason);
  }
}

export function compactionFailureDiagnosticMessage(reason: CompactionFailureReason): string {
  switch (reason) {
    case "context_too_large":
      return "This message is too long for this chat's model.";
    case "context_window_exceeded":
      return "This conversation still exceeds the model's context window after compaction. Try a smaller request.";
    default:
      return compactionFailedCopy;
  }
}

export function compactionFailureMeridianError(failure: CompactionFailureOutcome, message: string) {
  const code =
    failure.reason === "context_too_large" ||
    failure.reason === "context_window_exceeded" ||
    failure.reason === "credits_exhausted"
      ? failure.reason
      : "compaction_failed";
  return {
    ...meridianErrorFromSystem(code, message),
    details: {
      reason: failure.reason,
      phase: failure.phase,
      ...(failure.estimatedTokens === undefined
        ? {}
        : { estimatedTokens: failure.estimatedTokens }),
      ...(failure.fitLimitTokens === undefined ? {} : { fitLimitTokens: failure.fitLimitTokens }),
    },
  };
}

export function compactionFailureFrom(
  error: unknown,
  phase: CompactionFailurePhase,
): CompactionFailureOutcome {
  if (error instanceof CompactionFailureError) return error.outcome;
  if (error instanceof CompactionPreparationError) return { reason: error.reason, phase };
  return { reason: "compaction_failed", phase };
}

export function summaryCompactionFailure(
  reason: SummaryRejectionReason | undefined,
): CompactionFailureOutcome {
  return { reason: reason ?? "compaction_failed", phase: "summary" };
}

export function decideCompaction(input: {
  request: GenerateRequest;
  turns: Turn[];
  activeHistory: ProjectedActiveHistory;
  blocks: Block[];
  triggerTokens: number;
  tailBudgetBaseTokens: number;
  fitLimitTokens: number;
  forcedDecision?: ForcedCompactionDecision;
  wrapUpCompleted?: boolean;
  pinnedRequestTurnIds?: ReadonlySet<string>;
  controlMessageId?: string;
  instructions?: string;
  tokenizer: TokenizerFamily;
  tokensBefore: number;
}): CompactionDecision {
  const fitLimitTokens = input.forcedDecision?.fitLimitTokens ?? input.fitLimitTokens;
  const { tokensBefore } = input;
  if (!input.forcedDecision && !input.wrapUpCompleted && tokensBefore < input.triggerTokens)
    return { kind: "generate" };
  const autoBelowHardFit = !input.forcedDecision && tokensBefore < fitLimitTokens;
  // Reserve a full wrap-up room below warn so the summary and next turns don't immediately re-trigger compaction.
  const wrapUpRoom = Math.max(0, input.tailBudgetBaseTokens - input.triggerTokens);
  const autoTargetTokens = Math.max(0, input.triggerTokens - wrapUpRoom);
  const planInput = {
    turns: input.turns,
    blocks: input.blocks,
    fitLimitTokens,
    tailBudgetBaseTokens: Math.min(input.tailBudgetBaseTokens, fitLimitTokens, tokensBefore),
    ...(autoBelowHardFit ? { tailLimitTokens: Math.min(autoTargetTokens, fitLimitTokens) } : {}),
    pinnedRequestTurnIds: input.pinnedRequestTurnIds,
    fixedOverheadTokens: estimateRequestTokens({
      tokenizer: input.tokenizer,
      request: {
        ...input.request,
        messages: input.request.messages.filter((message) => message.role === "system"),
      },
      baseline: null,
    }),
    tokenizer: input.tokenizer,
  } satisfies Parameters<typeof planCompaction>[0];
  const canCompact = (candidate: CompactionPlan): boolean =>
    candidate.outcome === "planned" &&
    projectCompactedHistory(input.activeHistory, candidate).turns.some(
      (turn) => !isCompactionSummaryTurn(turn),
    );
  let plan = planCompaction(planInput);
  if (
    input.forcedDecision?.trigger === "manual" &&
    (plan.outcome === "no_compaction" ||
      projectCompactedHistory(input.activeHistory, plan).blocks.length === 0)
  ) {
    plan = planCompaction({ ...planInput, minimalTail: true });
  }
  if (input.forcedDecision?.trigger === "manual") {
    return {
      kind: "compact",
      plan,
      requestInHand: input.request,
      trigger: "manual",
      fitLimitTokens,
      tokensBefore,
      ...(input.controlMessageId ? { controlMessageId: input.controlMessageId } : {}),
      ...(input.instructions ? { instructions: input.instructions } : {}),
      ...(plan.outcome === "no_compaction" ? { refusal: "compaction_failed" as const } : {}),
    };
  }
  if (!canCompact(plan)) {
    return input.forcedDecision ? { kind: "too_large", plan } : { kind: "generate" };
  }
  if (autoBelowHardFit && plan.minimalTailTokens >= autoTargetTokens) {
    return { kind: "generate" };
  }
  return {
    kind: "compact",
    plan,
    requestInHand: input.request,
    trigger: input.forcedDecision?.trigger ?? "auto",
    fitLimitTokens,
    ...(input.forcedDecision?.knownTooLarge
      ? { knownTooLarge: input.forcedDecision.knownTooLarge }
      : {}),
    tokensBefore,
  };
}
