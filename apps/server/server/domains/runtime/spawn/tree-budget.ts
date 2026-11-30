import type { MeridianError } from "@meridian/contracts/errors";
import { meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { TreeBudget } from "@meridian/contracts/spawn";

export function assertCostBudget(
  budget: TreeBudget,
  additionalMillicredits: number,
): MeridianError | null {
  if (
    (additionalMillicredits === 0 && budget.spent.costMillicredits >= budget.maxCostMillicredits) ||
    budget.spent.costMillicredits + additionalMillicredits > budget.maxCostMillicredits
  ) {
    return meridianErrorFromSystem(
      "cost_budget_exceeded",
      `Cost budget exhausted (${budget.maxCostMillicredits} millicredits)`,
    );
  }
  return null;
}

export function recordCostSpend(budget: TreeBudget, millicredits: number): void {
  budget.spent.costMillicredits += millicredits;
}
