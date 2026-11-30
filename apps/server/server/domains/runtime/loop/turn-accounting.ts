import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { TreeBudget } from "@meridian/contracts/spawn";
import type { Thread } from "@meridian/contracts/threads";
import type { GenerateRequest, GenerateResult, ModelInfo } from "@meridian-flow/runtime/gateway";
import type { BillingUsagePolicy, ModelCallReservation } from "../../billing/index.js";
import {
  type ComputedModelCost,
  computeModelCost,
  type ModelTokenRateSource,
  maxModelCallMillicredits,
} from "../costing/pricing.js";
import { assertCostBudget, recordCostSpend } from "../spawn/tree-budget.js";
import { estimateRequestTokens } from "./compaction/estimate.js";

export interface TurnAccountingDeps {
  billingUsage: BillingUsagePolicy;
  rateSource: ModelTokenRateSource;
}

export interface TurnAccounting {
  assertPreIterationBudget(treeBudget: TreeBudget, thread: Thread): Promise<MeridianError | null>;
  /** Holds the call's maximum cost against the balance until its debit lands or `release`. */
  reserveModelCall(
    thread: Thread,
    request: Pick<GenerateRequest, "messages" | "tools">,
    model: ModelInfo | null,
  ): Promise<MeridianError | null>;
  release(): void;
  computeAndDebit(
    response: Pick<GenerateResult, "provider" | "model" | "usage" | "meteringStatus">,
    thread: Thread,
    threadId: ThreadId,
    turnId: TurnId,
    treeBudget: TreeBudget,
    usageEventId: string,
  ): Promise<ComputedModelCost>;
}

const creditsExhausted = () =>
  meridianErrorFromSystem(
    "credits_exhausted",
    "Your usage balance is exhausted; add balance before starting another model call",
  );

export function createTurnAccounting(deps: TurnAccountingDeps): TurnAccounting {
  const recordedSpend = new Set<string>();
  let held: ModelCallReservation | null = null;
  const release = () => {
    held?.release();
    held = null;
  };
  return {
    release,
    async reserveModelCall(thread, request, model) {
      release();
      const estimate = model
        ? maxModelCallMillicredits({
            provider: model.provider,
            model: model.id,
            inputTokens: estimateRequestTokens({
              request,
              baseline: null,
              tokenizer: model.tokenizer,
            }),
            maxOutputTokens: model.maxOutputTokens,
            rateSource: deps.rateSource,
          })
        : 0n;
      held = await deps.billingUsage.reserveModelCall(thread.userId, estimate);
      return held ? null : creditsExhausted();
    },
    async assertPreIterationBudget(
      treeBudget: TreeBudget,
      thread: Thread,
    ): Promise<MeridianError | null> {
      const costBudgetError = assertCostBudget(treeBudget, 0);
      if (costBudgetError) return costBudgetError;

      if (!(await deps.billingUsage.canContinueModelCall(thread.userId))) {
        return creditsExhausted();
      }

      return null;
    },

    async computeAndDebit(
      response: Pick<GenerateResult, "provider" | "model" | "usage" | "meteringStatus">,
      thread: Thread,
      threadId: ThreadId,
      turnId: TurnId,
      treeBudget: TreeBudget,
      usageEventId: string,
    ): Promise<ComputedModelCost> {
      const computedCost = computeModelCost({
        provider: response.provider,
        model: response.model,
        usage: response.usage,
        meteringStatus: response.meteringStatus,
        rateSource: deps.rateSource,
      });

      if (BigInt(computedCost.millicredits) > 0n) {
        await deps.billingUsage.debit({
          userId: thread.userId,
          rootThreadId: thread.rootThreadId,
          threadId: threadId as string,
          turnId: turnId as string,
          millicredits: computedCost.millicredits,
          usageEventId,
        });
      }

      release();
      if (!recordedSpend.has(usageEventId)) {
        recordCostSpend(treeBudget, Number(computedCost.millicredits));
        recordedSpend.add(usageEventId);
      }
      return computedCost;
    },
  };
}
