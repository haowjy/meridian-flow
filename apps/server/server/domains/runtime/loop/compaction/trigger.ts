export interface CompactionPolicy {
  budgetTokens: number;
  outputReserveCeilingTokens: number;
  wrapUpRoomFraction: number;
}

export interface ResolveCompactionTriggerInput {
  contextWindow: number;
  maxOutputTokens: number;
  policy: CompactionPolicy;
}

export interface CompactionTrigger {
  warnThresholdTokens: number;
  compactThresholdTokens: number;
  hardFitLimitTokens: number;
}

export function outputReserveTokens(
  model: { maxOutputTokens: number },
  outputReserveCeilingTokens: number,
): number {
  return Math.min(model.maxOutputTokens, outputReserveCeilingTokens);
}

export function hardFitLimitTokens(
  model: { contextWindow: number; maxOutputTokens: number },
  outputReserveCeilingTokens: number,
): number {
  return Math.max(0, model.contextWindow - outputReserveTokens(model, outputReserveCeilingTokens));
}

export function resolveCompactionTrigger(input: ResolveCompactionTriggerInput): CompactionTrigger {
  const { policy } = input;
  const reserve = outputReserveTokens(input, policy.outputReserveCeilingTokens);
  const wrapUpRoom = Math.floor(reserve * policy.wrapUpRoomFraction);
  const hardFit = hardFitLimitTokens(input, policy.outputReserveCeilingTokens);
  const budget = Math.min(policy.budgetTokens, input.contextWindow);
  const compactThresholdTokens = Math.min(Math.max(0, budget - reserve), hardFit);
  const warnThresholdTokens = Math.max(0, compactThresholdTokens - wrapUpRoom);

  return {
    warnThresholdTokens,
    compactThresholdTokens,
    hardFitLimitTokens: hardFit,
  };
}
