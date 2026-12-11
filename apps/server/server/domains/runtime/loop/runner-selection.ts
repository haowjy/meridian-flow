import type { UserId } from "@meridian/contracts";
import type { TurnId } from "@meridian/contracts/runtime";
import type { Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import { LOOP_RUNNER } from "./thread-setup.js";

export interface ClaudeModelEndpoint {
  wireModel: string;
  wire: ModelInfo["wire"];
  canonicalProvider: string;
  canonicalModel: string;
  promptCache?: PromptCacheDescriptor;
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
  sandboxHostConfigured: boolean;
  devForceRunner?: RunnerKind;
}

export function resolveTurnRunner(input: {
  threadKind: Thread["kind"];
  turnRole: Turn["role"];
  sandboxHostConfigured: boolean;
  devForceRunner?: RunnerKind;
}): RunnerKind {
  if (input.turnRole !== "assistant" || input.threadKind === "subagent") return LOOP_RUNNER;
  if (!input.sandboxHostConfigured) return LOOP_RUNNER;
  return input.devForceRunner ?? LOOP_RUNNER;
}

export function resolveTurnRunnerForDeps(
  deps: {
    runnerSelection?: RunnerSelectionPolicy;
  },
  input: {
    thread: Pick<Thread, "kind">;
    turnRole: Turn["role"];
  },
): RunnerKind {
  return resolveTurnRunner({
    threadKind: input.thread.kind,
    turnRole: input.turnRole,
    sandboxHostConfigured: deps.runnerSelection?.sandboxHostConfigured ?? false,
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
