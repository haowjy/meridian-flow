import type { UserId } from "@meridian/contracts";
import type { AiProviderId, ProviderCredentialId } from "@meridian/contracts/providers";
import type { TurnId } from "@meridian/contracts/runtime";
import type { JsonObject, JsonValue, Thread, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import { type RunnerKind, resolveRunnerStart } from "@meridian-flow/runtime/loop";
import { z } from "zod";
import type { ActiveProviderRoute } from "../../providers/index.js";
import type { TurnRepository } from "../../threads/index.js";
import type { ModelCallByoFunding } from "../model-call.js";
import { sinceLastCompaction } from "./canonical-history.js";
import { byoCachePartition, FLOW_CACHE_PARTITION, LOOP_RUNNER } from "./thread-setup.js";

export type ModelMaker = (modelId: string | undefined) => string | undefined;

export type PinnedAnthropicByo = {
  authMode: "api_key";
  credentialId: ProviderCredentialId;
};

export type TurnPayer = {
  anthropicByo: PinnedAnthropicByo | null;
};

export type TurnRoute =
  | { kind: "flow_credits" }
  | ({ kind: "anthropic_api_key" } & PinnedAnthropicByo)
  | { kind: "claude_plan" };

export interface TurnRunnerSelector {
  modelMaker: ModelMaker;
  resolveRunner(input: {
    threadKind: Thread["kind"];
    turnRole: Turn["role"];
    route: TurnRoute;
  }): RunnerKind;
}

const pinnedAnthropicByoSchema = z.object({
  authMode: z.literal("api_key"),
  credentialId: z.string(),
});

// Strips any pre-cleanup `route` property persisted by earlier builds; route is derived per model.
const turnPayerSchema = z.object({
  anthropicByo: pinnedAnthropicByoSchema.nullable(),
});

export const FLOW_CREDITS_ROUTE: TurnRoute = { kind: "flow_credits" };

export function flowCreditsPayer(): TurnPayer {
  return { anthropicByo: null };
}

export function isAnthropicModel(modelId: string | undefined, modelMaker: ModelMaker): boolean {
  return modelMaker(modelId) === "anthropic";
}

export function deriveTurnRoute(
  payer: TurnPayer,
  modelId: string | undefined,
  modelMaker: ModelMaker,
): TurnRoute {
  if (payer.anthropicByo && isAnthropicModel(modelId, modelMaker)) {
    return { kind: "anthropic_api_key", ...payer.anthropicByo };
  }
  return FLOW_CREDITS_ROUTE;
}

export function fundingForRoute(route: TurnRoute): "writer_credits" | ModelCallByoFunding {
  return route.kind === "anthropic_api_key"
    ? { kind: "byo", credentialId: route.credentialId }
    : "writer_credits";
}

export function summaryFundingForRoute(route: TurnRoute): "flow_sponsored" | "writer_credits" {
  return route.kind === "anthropic_api_key" ? "flow_sponsored" : "writer_credits";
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
  const { anthropicByo } = parsed.data;
  return {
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

function pinnedAnthropicByo(active: ActiveProviderRoute): PinnedAnthropicByo | null {
  if (active.route !== "api_key") return null;
  return {
    authMode: "api_key",
    credentialId: active.credential.id,
  };
}

/**
 * Resolve the writer's account payer once when adopting a new writer request.
 * All follow-on work (tool continuations, compaction, retries, resumed turns, subagents)
 * reads the stored TurnPayer instead of calling this.
 */
export async function adoptTurnPayer(
  deps: {
    providerCredentials: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  userId: UserId,
): Promise<TurnPayer> {
  const active = await deps.providerCredentials.readActiveRoute(userId, "anthropic");
  return { anthropicByo: pinnedAnthropicByo(active) };
}

/** Resolve handoff brief funding once when the writer starts a handoff. */
export async function resolveHandoffPayerFunding(
  deps: {
    runnerSelection: Pick<TurnRunnerSelector, "modelMaker">;
    providerCredentials: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  input: {
    userId: UserId;
    modelIds: readonly (string | undefined)[];
  },
): Promise<"writer_credits" | "flow_sponsored"> {
  const touchesAnthropic = input.modelIds.some((modelId) =>
    isAnthropicModel(modelId, deps.runnerSelection.modelMaker),
  );
  if (!touchesAnthropic) return "writer_credits";
  const active = await deps.providerCredentials.readActiveRoute(input.userId, "anthropic");
  return active.route === "api_key" ? "flow_sponsored" : "writer_credits";
}

/** Read-only candidate route preview for swap preview UI (never used by turn execution). */
export async function previewSwapTurnRoute(input: {
  userId: UserId;
  modelId: string | undefined;
  readActiveRoute: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>;
  modelMaker: ModelMaker;
}): Promise<{ route: TurnRoute; cachePartition: string }> {
  if (!isAnthropicModel(input.modelId, input.modelMaker)) {
    return { route: FLOW_CREDITS_ROUTE, cachePartition: FLOW_CACHE_PARTITION };
  }
  const active = await input.readActiveRoute(input.userId, "anthropic");
  const route = deriveTurnRoute(
    { anthropicByo: pinnedAnthropicByo(active) },
    input.modelId,
    input.modelMaker,
  );
  return {
    route,
    cachePartition:
      active.route === "api_key"
        ? byoCachePartition(active.credential.id, active.credential.version)
        : FLOW_CACHE_PARTITION,
  };
}

export function resolveTurnRunner(input: {
  threadKind: Thread["kind"];
  turnRole: Turn["role"];
  route: TurnRoute;
  devForceClaudeHarness?: boolean;
}): RunnerKind {
  if (input.turnRole !== "assistant" || input.threadKind === "subagent") return LOOP_RUNNER;
  if (input.route.kind === "claude_plan") return "claude";
  if (input.route.kind === "flow_credits" && input.devForceClaudeHarness) return "claude";
  return LOOP_RUNNER;
}

export async function runnerStartFor(
  turns: readonly Turn[],
  runner: RunnerKind,
  repos: { turns: Pick<TurnRepository, "hasSessionBeyond"> },
) {
  const branch = sinceLastCompaction(turns);
  const lastRef = branch.findLast((turn) => turn.externalSessionRef)?.externalSessionRef;
  const superseded = Boolean(lastRef && (await repos.turns.hasSessionBeyond(lastRef)));
  return resolveRunnerStart(branch, runner, {
    isSessionSuperseded: () => superseded,
  });
}
