import type { UserId } from "@meridian/contracts";
import type { AiProviderId, ProviderCredentialId } from "@meridian/contracts/providers";
import type { TurnId } from "@meridian/contracts/runtime";
import type { JsonObject, JsonValue, Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import type { RunnerKind } from "@meridian-flow/runtime/loop";
import { z } from "zod";
import type { ActiveProviderRoute } from "../../providers/index.js";
import { byoCachePartition, FLOW_CACHE_PARTITION, LOOP_RUNNER } from "./thread-setup.js";

export type PinnedAnthropicByo = {
  authMode: "api_key";
  credentialId: ProviderCredentialId;
};

export type TurnRouteDecision =
  | {
      kind: "flow_loop";
      runner: "loop";
      billing: "flow_credits";
    }
  | ({
      kind: "byo_loop";
      runner: "loop";
      billing: "writer";
    } & PinnedAnthropicByo);

export type TurnPayer = {
  route: TurnRouteDecision;
  anthropicByo: PinnedAnthropicByo | null;
};

const pinnedAnthropicByoSchema = z.object({
  authMode: z.literal("api_key"),
  credentialId: z.string(),
});

const turnRouteDecisionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("flow_loop"),
    runner: z.literal("loop"),
    billing: z.literal("flow_credits"),
  }),
  z.object({
    kind: z.literal("byo_loop"),
    runner: z.literal("loop"),
    billing: z.literal("writer"),
    authMode: z.literal("api_key"),
    credentialId: z.string(),
  }),
]);

const turnPayerSchema = z.object({
  route: turnRouteDecisionSchema,
  anthropicByo: pinnedAnthropicByoSchema.nullable(),
});

export const FLOW_CREDITS_ROUTE: TurnRouteDecision = {
  kind: "flow_loop",
  runner: LOOP_RUNNER,
  billing: "flow_credits",
};

export function flowCreditsPayer(): TurnPayer {
  return { route: FLOW_CREDITS_ROUTE, anthropicByo: null };
}

export function fundingForRoute(route: TurnRouteDecision): "byo" | "writer_credits" {
  return route.kind === "byo_loop" ? "byo" : "writer_credits";
}

export function summaryFundingForPayer(payer: TurnPayer): "flow_sponsored" | "writer_credits" {
  return payer.route.kind === "byo_loop" ? "flow_sponsored" : "writer_credits";
}

export function isAnthropicModel(
  modelId: string | undefined,
  modelMaker?: (modelId: string | undefined) => string | undefined,
): boolean {
  const maker = modelMaker?.(modelId) ?? (modelId?.startsWith("claude-") ? "anthropic" : undefined);
  return maker === "anthropic";
}

export function deriveTurnPayerForModel(
  payer: TurnPayer,
  modelId: string | undefined,
  modelMaker?: (modelId: string | undefined) => string | undefined,
): TurnPayer {
  if (payer.anthropicByo && isAnthropicModel(modelId, modelMaker)) {
    return {
      route: {
        kind: "byo_loop",
        runner: LOOP_RUNNER,
        billing: "writer",
        ...payer.anthropicByo,
      },
      anthropicByo: payer.anthropicByo,
    };
  }
  return {
    route: FLOW_CREDITS_ROUTE,
    anthropicByo: payer.anthropicByo,
  };
}

export function withTurnPayer(metadata: Turn["metadata"], payer: TurnPayer): JsonObject {
  const base =
    metadata && typeof metadata === "object" && !Array.isArray(metadata)
      ? (metadata as JsonObject)
      : {};
  return { ...base, payer: payer as unknown as JsonValue };
}

export function readTurnPayer(turn: Pick<Turn, "metadata"> | null | undefined): TurnPayer | null {
  const metadata = turn?.metadata;
  if (
    !metadata ||
    typeof metadata !== "object" ||
    Array.isArray(metadata) ||
    !("payer" in metadata)
  ) {
    return null;
  }
  const parsed = turnPayerSchema.safeParse(metadata.payer);
  if (!parsed.success) return null;
  const { route, anthropicByo } = parsed.data;
  return {
    route:
      route.kind === "byo_loop"
        ? { ...route, credentialId: route.credentialId as ProviderCredentialId }
        : route,
    anthropicByo: anthropicByo
      ? { ...anthropicByo, credentialId: anthropicByo.credentialId as ProviderCredentialId }
      : null,
  };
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

function pinnedAnthropicByo(active: ActiveProviderRoute): PinnedAnthropicByo | null {
  if (active.route !== "api_key") return null;
  // Own Anthropic API keys always run on Flow's loop runner (for both primary chats and subagents)
  // and never silently fall back to Flow credits, even if the credential row disappeared mid-race.
  return {
    authMode: "api_key",
    credentialId: active.credential?.id ?? ("" as ProviderCredentialId),
  };
}

async function readAccountAnthropicByo(
  readActiveRoute:
    | ((userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>)
    | undefined,
  userId: UserId,
): Promise<PinnedAnthropicByo | null> {
  if (!readActiveRoute) return null;
  return pinnedAnthropicByo(await readActiveRoute(userId, "anthropic"));
}

/**
 * Resolve the writer's account payer once when adopting a new writer request.
 * All follow-on work (tool continuations, compaction, retries, resumed turns, subagents)
 * reads the stored TurnPayer from the owning turn record instead of calling this.
 */
export async function adoptTurnPayer(
  deps: {
    runnerSelection?: RunnerSelectionPolicy;
    providerCredentials?: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  input: {
    userId: UserId;
    modelId: string | undefined;
  },
): Promise<TurnPayer> {
  const anthropicByo = await readAccountAnthropicByo(
    deps.providerCredentials?.readActiveRoute,
    input.userId,
  );
  return deriveTurnPayerForModel(
    { route: FLOW_CREDITS_ROUTE, anthropicByo },
    input.modelId,
    deps.runnerSelection?.modelMaker,
  );
}

/** Resolve handoff brief funding once when the writer starts a handoff. */
export async function resolveHandoffPayerFunding(
  deps: {
    runnerSelection?: RunnerSelectionPolicy;
    providerCredentials?: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  input: {
    userId: UserId;
    modelIds: readonly (string | undefined)[];
  },
): Promise<"writer_credits" | "flow_sponsored"> {
  const touchesAnthropic = input.modelIds.some((modelId) =>
    isAnthropicModel(modelId, deps.runnerSelection?.modelMaker),
  );
  if (!touchesAnthropic) return "writer_credits";
  const anthropicByo = await readAccountAnthropicByo(
    deps.providerCredentials?.readActiveRoute,
    input.userId,
  );
  return anthropicByo ? "flow_sponsored" : "writer_credits";
}

/** Read-only candidate route preview for swap preview UI (never used by turn execution). */
export async function previewSwapTurnRoute(input: {
  userId: UserId;
  modelId: string | undefined;
  readActiveRoute?: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>;
  modelMaker?: (modelId: string | undefined) => string | undefined;
}): Promise<{ route: TurnRouteDecision; cachePartition: string }> {
  if (!isAnthropicModel(input.modelId, input.modelMaker) || !input.readActiveRoute) {
    return { route: FLOW_CREDITS_ROUTE, cachePartition: FLOW_CACHE_PARTITION };
  }
  const active = await input.readActiveRoute(input.userId, "anthropic");
  const { route } = deriveTurnPayerForModel(
    { route: FLOW_CREDITS_ROUTE, anthropicByo: pinnedAnthropicByo(active) },
    input.modelId,
    input.modelMaker,
  );
  return {
    route,
    cachePartition:
      route.kind === "byo_loop"
        ? byoCachePartition(
            route.credentialId,
            active.route === "api_key" ? (active.credential?.version ?? 0) : 0,
          )
        : FLOW_CACHE_PARTITION,
  };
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
