import type { UserId } from "@meridian/contracts";
import type { AiProviderId, ProviderCredentialId } from "@meridian/contracts/providers";
import type { TurnId } from "@meridian/contracts/runtime";
import type { Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import type { ActiveProviderRoute } from "../../providers/index.js";
import type { ModelCallFunding } from "../model-call.js";
import { LOOP_RUNNER } from "./thread-setup.js";

export type TurnRouteDecision =
  | {
      kind: "flow_loop";
      runner: "loop";
      billing: "flow_credits" | "flow_sponsored";
    }
  | {
      kind: "byo_loop";
      runner: "loop";
      billing: "writer";
      authMode: "api_key";
      credentialId: ProviderCredentialId;
      credentialVersion: number;
    };

export function fundingForRoute(route: TurnRouteDecision): ModelCallFunding {
  if (route.kind === "byo_loop") return "byo";
  return route.billing === "flow_sponsored" ? "flow_sponsored" : "writer_credits";
}

export function sameTurnRoute(a: TurnRouteDecision, b: TurnRouteDecision): boolean {
  if (a.kind !== b.kind || a.runner !== b.runner || a.billing !== b.billing) return false;
  if (a.kind === "byo_loop" && b.kind === "byo_loop") {
    return (
      a.authMode === b.authMode &&
      a.credentialId === b.credentialId &&
      a.credentialVersion === b.credentialVersion
    );
  }
  return true;
}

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
  modelMaker?: (modelId: string | undefined) => string | undefined;
}

export async function resolveTurnRoute(input: {
  userId: UserId;
  threadKind: Thread["kind"];
  turnRole: Turn["role"];
  modelId: string | undefined;
  readActiveRoute?: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>;
  modelMaker?: (modelId: string | undefined) => string | undefined;
}): Promise<TurnRouteDecision> {
  const maker =
    input.modelMaker?.(input.modelId) ??
    (input.modelId?.startsWith("claude-") ? "anthropic" : undefined);

  if (!input.readActiveRoute || maker !== "anthropic") {
    return { kind: "flow_loop", runner: LOOP_RUNNER, billing: "flow_credits" };
  }

  const active = await input.readActiveRoute(input.userId, "anthropic");
  if (active.route !== "api_key") {
    return { kind: "flow_loop", runner: LOOP_RUNNER, billing: "flow_credits" };
  }

  if (input.turnRole === "compaction") {
    return { kind: "flow_loop", runner: LOOP_RUNNER, billing: "flow_sponsored" };
  }

  // Own Anthropic API keys always run on Flow's loop runner (for both primary chats and subagents)
  // and never silently fall back to Flow credits, even if the credential row disappeared mid-race.
  return {
    kind: "byo_loop",
    runner: LOOP_RUNNER,
    billing: "writer",
    authMode: "api_key",
    credentialId: active.credential?.id ?? ("" as ProviderCredentialId),
    credentialVersion: active.credential?.version ?? 0,
  };
}

export async function resolveTurnRouteForDeps(
  deps: {
    runnerSelection?: RunnerSelectionPolicy;
    providerCredentials?: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  input: {
    thread: Pick<Thread, "userId" | "kind">;
    turnRole: Turn["role"];
    modelId: string | undefined;
  },
): Promise<TurnRouteDecision> {
  return resolveTurnRoute({
    userId: input.thread.userId,
    threadKind: input.thread.kind,
    turnRole: input.turnRole,
    modelId: input.modelId,
    readActiveRoute: deps.providerCredentials?.readActiveRoute,
    modelMaker: deps.runnerSelection?.modelMaker,
  });
}

export function resolveTurnRunner(input: {
  threadKind: Thread["kind"];
  turnRole: Turn["role"];
  sandboxHostConfigured: boolean;
  devForceRunner?: RunnerKind;
  route?: TurnRouteDecision;
}): RunnerKind {
  if (input.route?.kind === "byo_loop") return LOOP_RUNNER;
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
    route?: TurnRouteDecision;
  },
): RunnerKind {
  return resolveTurnRunner({
    threadKind: input.thread.kind,
    turnRole: input.turnRole,
    sandboxHostConfigured: deps.runnerSelection?.sandboxHostConfigured ?? false,
    devForceRunner: deps.runnerSelection?.devForceRunner,
    route: input.route,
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
