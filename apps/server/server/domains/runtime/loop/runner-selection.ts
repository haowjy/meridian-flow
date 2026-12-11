import type { UserId } from "@meridian/contracts";
import type { TurnId } from "@meridian/contracts/runtime";
import type { Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import { LOOP_RUNNER } from "./thread-setup.js";

export interface ClaudeModelEndpoint {
  wireModel: string;
  wire: ModelInfo["wire"];
  canonicalProvider: string;
  canonicalModel: string;
  bare: boolean;
  env: Record<string, string>;
}

export type ResolveClaudeModelEndpoint = (input: {
  modelId: string;
  turnId?: TurnId;
  userId?: UserId;
}) => ClaudeModelEndpoint;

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
