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
  outputReserveTokens: number;
}

export function resolveCompactionTrigger(input: ResolveCompactionTriggerInput): CompactionTrigger {
  const { policy } = input;
  const outputReserveTokens = Math.min(input.maxOutputTokens, policy.outputReserveCeilingTokens);
  const wrapUpRoom = Math.floor(outputReserveTokens * policy.wrapUpRoomFraction);
  const hardFitLimitTokens = Math.max(0, input.contextWindow - outputReserveTokens);
  const budget = Math.min(policy.budgetTokens, input.contextWindow);
  const compactThresholdTokens = Math.min(
    Math.max(0, budget - outputReserveTokens),
    hardFitLimitTokens,
  );
  const warnThresholdTokens = Math.max(0, compactThresholdTokens - wrapUpRoom);

  return {
    warnThresholdTokens,
    compactThresholdTokens,
    hardFitLimitTokens,
    outputReserveTokens,
  };
}
