import type { UserId } from "@meridian/contracts";
import {
  AI_PROVIDERS,
  type AiProviderId,
  type ProviderCredentialId,
} from "@meridian/contracts/providers";
import type { TurnId } from "@meridian/contracts/runtime";
import type { JsonObject, JsonValue, Turn } from "@meridian/contracts/threads";
import type { ModelInfo, PromptCacheDescriptor } from "@meridian-flow/runtime/gateway";
import { type RunnerKind, resolveRunnerStart } from "@meridian-flow/runtime/loop";
import { z } from "zod";
import { openrouterSlugFor } from "../../../shared/model-availability.js";
import type { ActiveProviderRoute } from "../../providers/index.js";
import type { TurnRepository } from "../../threads/index.js";
import type { ModelCallByoFunding } from "../model-call.js";
import { sinceLastCompaction } from "./canonical-history.js";
import { byoCachePartition, FLOW_CACHE_PARTITION } from "./thread-setup.js";

export type ModelMaker = (modelId: string | undefined) => string | undefined;

export type PinnedByo = {
  authMode: "api_key";
  credentialId: ProviderCredentialId;
};

export type TurnPayer = {
  byo: Partial<Record<AiProviderId, PinnedByo>>;
};

export type TurnRoute =
  | { kind: "flow_credits" }
  | ({ kind: "byo_api_key"; provider: AiProviderId } & PinnedByo);

const DIRECT_BYO_PROVIDERS = new Set<string>(["anthropic", "openai", "google"]);

const pinnedByoSchema = z.object({
  authMode: z.literal("api_key"),
  credentialId: z.string(),
});

const turnPayerSchema = z.object({
  byo: z.partialRecord(z.enum(AI_PROVIDERS), pinnedByoSchema),
});

// Backward compatibility for turns persisted before multi-provider BYOK.
const legacyTurnPayerSchema = z.object({
  anthropicByo: pinnedByoSchema.nullable(),
});

export const FLOW_CREDITS_ROUTE: TurnRoute = { kind: "flow_credits" };

export function flowCreditsPayer(): TurnPayer {
  return { byo: {} };
}

export function directByoProviderForMaker(maker: string | undefined): AiProviderId | null {
  if (!maker || !DIRECT_BYO_PROVIDERS.has(maker)) return null;
  return maker as AiProviderId;
}

export function deriveTurnRoute(
  payer: TurnPayer,
  modelId: string | undefined,
  modelMaker: ModelMaker,
  isOpenRouterModel?: (modelId: string | undefined) => boolean,
): TurnRoute {
  const maker = modelMaker(modelId);
  const directProvider = directByoProviderForMaker(maker);
  if (directProvider) {
    const pinned = payer.byo[directProvider];
    if (pinned) {
      return { kind: "byo_api_key", provider: directProvider, ...pinned };
    }
  }
  const openrouter = payer.byo.openrouter;
  const openrouterSupported = isOpenRouterModel
    ? isOpenRouterModel(modelId)
    : openrouterSlugFor(modelId, maker) !== null;
  if (openrouter && openrouterSupported) {
    return { kind: "byo_api_key", provider: "openrouter", ...openrouter };
  }
  return FLOW_CREDITS_ROUTE;
}

export function fundingForRoute(route: TurnRoute): "writer_credits" | ModelCallByoFunding {
  return route.kind === "byo_api_key"
    ? { kind: "byo", provider: route.provider, credentialId: route.credentialId }
    : "writer_credits";
}

export function summaryFundingForRoute(route: TurnRoute): "flow_sponsored" | "writer_credits" {
  return route.kind === "byo_api_key" ? "flow_sponsored" : "writer_credits";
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
  if (parsed.success) {
    const byo: Partial<Record<AiProviderId, PinnedByo>> = {};
    for (const provider of AI_PROVIDERS) {
      const entry = parsed.data.byo[provider];
      if (entry) {
        byo[provider] = {
          authMode: entry.authMode,
          credentialId: entry.credentialId as ProviderCredentialId,
        };
      }
    }
    return { byo };
  }
  const legacy = legacyTurnPayerSchema.safeParse(metadata.payer);
  if (legacy.success) {
    const { anthropicByo } = legacy.data;
    return {
      byo: anthropicByo
        ? {
            anthropic: {
              authMode: anthropicByo.authMode,
              credentialId: anthropicByo.credentialId as ProviderCredentialId,
            },
          }
        : {},
    };
  }
  return null;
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

async function readActiveByoRoutes(
  readActiveRoute: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>,
  userId: UserId,
): Promise<{
  payer: TurnPayer;
  versions: Partial<Record<AiProviderId, number>>;
}> {
  const results = await Promise.all(
    AI_PROVIDERS.map(
      async (provider) => [provider, await readActiveRoute(userId, provider)] as const,
    ),
  );
  const byo: Partial<Record<AiProviderId, PinnedByo>> = {};
  const versions: Partial<Record<AiProviderId, number>> = {};
  for (const [provider, active] of results) {
    if (active.route === "api_key") {
      byo[provider] = { authMode: "api_key", credentialId: active.credential.id };
      versions[provider] = active.credential.version;
    }
  }
  return { payer: { byo }, versions };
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
  const { payer } = await readActiveByoRoutes(deps.providerCredentials.readActiveRoute, userId);
  return payer;
}

/** Resolve handoff brief funding once when the writer starts a handoff. */
export async function resolveHandoffPayerFunding(
  deps: {
    modelMaker: ModelMaker;
    providerCredentials: {
      readActiveRoute(userId: UserId, provider: AiProviderId): Promise<ActiveProviderRoute>;
    };
  },
  input: {
    userId: UserId;
    modelIds: readonly (string | undefined)[];
  },
): Promise<"writer_credits" | "flow_sponsored"> {
  const { payer } = await readActiveByoRoutes(
    deps.providerCredentials.readActiveRoute,
    input.userId,
  );
  const usesByo = input.modelIds.some(
    (modelId) => deriveTurnRoute(payer, modelId, deps.modelMaker).kind === "byo_api_key",
  );
  return usesByo ? "flow_sponsored" : "writer_credits";
}

/** Read-only candidate route preview for swap preview UI (never used by turn execution). */
export async function previewSwapTurnRoute(input: {
  userId: UserId;
  modelId: string | undefined;
  readActiveRoute: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>;
  modelMaker: ModelMaker;
}): Promise<{ route: TurnRoute; cachePartition: string }> {
  const { payer, versions } = await readActiveByoRoutes(input.readActiveRoute, input.userId);
  const route = deriveTurnRoute(payer, input.modelId, input.modelMaker);
  return {
    route,
    cachePartition:
      route.kind === "byo_api_key"
        ? byoCachePartition(route.credentialId, versions[route.provider] ?? 0)
        : FLOW_CACHE_PARTITION,
  };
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
