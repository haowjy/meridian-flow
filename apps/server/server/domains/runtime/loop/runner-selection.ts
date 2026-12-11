import type { UserId } from "@meridian/contracts";
import type { TurnId } from "@meridian/contracts/runtime";
import type { Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import type { TurnCreditAdmission } from "./ports.js";
import { LOOP_RUNNER } from "./thread-setup.js";

export interface ClaudeModelEndpoint {
  wireModel: string;
  wire: ModelInfo["wire"];
  canonicalProvider: string;
  canonicalModel: string;
  promptCache?: PromptCacheDescriptor;
  bare: boolean;
  env: Record<string, string>;
}

export interface EffectiveModelRoute {
  provider: string;
  model: string;
  wire: ModelInfo["wire"];
  promptCache?: PromptCacheDescriptor;
  endpoint?: ClaudeModelEndpoint;
}

export type ResolveClaudeModelEndpoint = (input: {
  modelId: string;
  turnId?: TurnId;
  userId?: UserId;
}) => ClaudeModelEndpoint;

export function resolveEffectiveModelRoute(input: {
  runner: RunnerKind;
  model?: Pick<ModelInfo, "id" | "provider" | "wire" | "promptCache"> | null;
  modelId?: string;
  resolveClaudeModelEndpoint?: ResolveClaudeModelEndpoint;
  userId?: UserId;
  turnId?: TurnId;
}): EffectiveModelRoute | undefined {
  if (input.runner === "claude" && input.resolveClaudeModelEndpoint) {
    const modelId = input.modelId ?? input.model?.id;
    if (!modelId) return undefined;
    const endpoint = input.resolveClaudeModelEndpoint({
      modelId,
      userId: input.userId,
      turnId: input.turnId,
    });
    return {
      provider: endpoint.canonicalProvider,
      model: endpoint.canonicalModel,
      wire: endpoint.wire,
      promptCache: endpoint.promptCache ?? input.model?.promptCache,
      endpoint,
    };
  }
  if (!input.model) return undefined;
  return {
    provider: input.model.provider,
    model: input.model.id,
    wire: input.model.wire,
    promptCache: input.model.promptCache,
  };
}

export interface RunnerSelectionPolicy {
  defaultRunnerForModel: (modelId: string) => RunnerKind | undefined;
  sandboxHostConfigured: boolean;
  devForceRunner?: RunnerKind;
}

export async function resolveTurnRunner(input: {
  threadKind: Thread["kind"];
  turnRole: Turn["role"];
  modelId: string | undefined;
  defaultRunnerForModel: (modelId: string) => RunnerKind | undefined;
  sandboxHostConfigured: boolean;
  isPaidUser: () => Promise<boolean>;
  devForceRunner?: RunnerKind;
}): Promise<RunnerKind> {
  if (input.turnRole !== "assistant" || input.threadKind === "subagent") return LOOP_RUNNER;
  if (!input.sandboxHostConfigured) return LOOP_RUNNER;
  if (input.devForceRunner) return input.devForceRunner;
  if (!input.modelId || input.defaultRunnerForModel(input.modelId) !== "claude") return LOOP_RUNNER;
  return (await input.isPaidUser()) ? "claude" : LOOP_RUNNER;
}

export function resolveTurnRunnerForDeps(
  deps: {
    runnerSelection?: RunnerSelectionPolicy;
    billingUsage: Pick<TurnCreditAdmission, "isPaidUser">;
  },
  input: {
    thread: Pick<Thread, "kind" | "userId">;
    turnRole: Turn["role"];
    modelId: string | undefined;
  },
): Promise<RunnerKind> {
  return resolveTurnRunner({
    threadKind: input.thread.kind,
    turnRole: input.turnRole,
    modelId: input.modelId,
    defaultRunnerForModel: deps.runnerSelection?.defaultRunnerForModel ?? (() => undefined),
    sandboxHostConfigured: deps.runnerSelection?.sandboxHostConfigured ?? false,
    isPaidUser: () => deps.billingUsage.isPaidUser(input.thread.userId),
    devForceRunner: deps.runnerSelection?.devForceRunner,
  });
}

export function sinceLastCompaction(turns: readonly Turn[]) {
  const boundary = turns.findLastIndex(
    (turn) => turn.role === "compaction" && turn.status === "complete" && !turn.forgottenBy,
  );
  return turns
    .slice(boundary + 1)
    .map((turn) => ({ ...turn, forgottenByTurnId: turn.forgottenBy }));
}
