import type { UserId } from "@meridian/contracts";
import { sameAgent } from "@meridian/contracts/agents";
import type { AiProviderId } from "@meridian/contracts/providers";
import type { TurnId } from "@meridian/contracts/runtime";
import type {
  Thread,
  ThreadSwapPreview,
  ThreadSwapPreviewRequest,
} from "@meridian/contracts/threads";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import { type RunnerKind, resolveRunnerStart } from "@meridian-flow/runtime/loop";
import { exactCredits } from "../../../shared/credits.js";
import type { ThreadAgentPreviewSetup } from "../../../shared/thread-agent-preview.js";
import type { ActiveProviderRoute } from "../../providers/index.js";
import {
  bakeAt,
  bakeInEffect,
  loadThreadConversationContext,
  loadThreadConversationTurns,
  type ThreadRepositories,
} from "../../threads/index.js";
import {
  type CostMargin,
  extraInputMillicredits,
  type ModelTokenRateSource,
} from "../costing/pricing.js";
import { projectActiveHistory } from "./compaction/index.js";
import {
  createPrefixCacheStateService,
  derivePrefixCacheState,
  lastPrefixResponse,
  promptCacheRetentionFor,
} from "./prefix-cache-state.js";
import {
  type ResolveClaudeModelEndpoint,
  resolveEffectiveModelRoute,
  resolveTurnRoute,
  resolveTurnRunner,
  sinceLastCompaction,
} from "./runner-selection.js";
import {
  byoCachePartition,
  FLOW_CACHE_PARTITION,
  LOOP_RUNNER,
  reasoningBeforeAgentSwap,
  resolvedEffort,
  sentModelSetupSchema,
} from "./thread-setup.js";

export const DEFAULT_COLD_CACHE_WARNING_MIN_INPUT_TOKENS = 50_000;

export type ThreadSwapPreviewDeps = {
  resolveCandidateSetup(
    thread: Thread,
    selection: ThreadSwapPreviewRequest["agent"],
    actorId: string,
  ): Promise<ThreadAgentPreviewSetup>;
  repos: Pick<
    ThreadRepositories,
    "threads" | "turns" | "blocks" | "promptBakes" | "modelResponses"
  >;
  resolveDispatchModel: (id: string | undefined) => ModelInfo | undefined;
  defaultModel?: string;
  offeredModel: (id: string) => Pick<ModelInfo, "displayName"> | undefined;
  rateSource: ModelTokenRateSource;
  margin: CostMargin;
  coldCacheWarningMinInputTokens?: number;
  sandboxHostConfigured?: boolean;
  devForceRunner?: RunnerKind;
  modelMaker?: (modelId: string | undefined) => string | undefined;
  readActiveRoute?: (userId: UserId, provider: AiProviderId) => Promise<ActiveProviderRoute>;
  resolveClaudeModelEndpoint?: ResolveClaudeModelEndpoint;
  hasRunnerSession?: (sessionId: string) => Promise<boolean>;
};

export async function previewThreadSwap(
  deps: ThreadSwapPreviewDeps,
  thread: Thread,
  candidate: ThreadSwapPreviewRequest,
  { actorId = thread.userId, nowMs = Date.now() } = {},
): Promise<ThreadSwapPreview> {
  const { repos } = deps;
  const threadId = thread.id;
  const candidateThread = {
    ...thread,
    overrides: {
      model: candidate.modelId === undefined ? thread.overrides.model : candidate.modelId,
      effort: candidate.effort === undefined ? thread.overrides.effort : candidate.effort,
    },
  };
  const [setup, facts, activeTurns] = await Promise.all([
    deps.resolveCandidateSetup(candidateThread, candidate.agent, actorId),
    createPrefixCacheStateService({ repos }).readHistory({ threadId }),
    loadThreadConversationTurns(repos, thread),
  ]);
  const candidateAgent = setup.agent;
  const model = deps.resolveDispatchModel(setup.model);
  const selectedModelId = setup.model ?? deps.defaultModel ?? model?.id;
  const effort = resolvedEffort(model, setup.effort);
  const targetTurnRoute = await resolveTurnRoute({
    userId: thread.userId,
    threadKind: thread.kind,
    turnRole: "assistant",
    modelId: selectedModelId,
    readActiveRoute: deps.readActiveRoute,
    modelMaker: deps.modelMaker,
  });
  const runner = resolveTurnRunner({
    threadKind: thread.kind,
    turnRole: "assistant",
    sandboxHostConfigured: deps.sandboxHostConfigured ?? false,
    devForceRunner: deps.devForceRunner,
    route: targetTurnRoute,
  });
  const targetRoute = resolveEffectiveModelRoute({
    runner,
    model,
    modelId: selectedModelId,
    resolveClaudeModelEndpoint: deps.resolveClaudeModelEndpoint,
    userId: thread.userId,
  });
  const targetProvider = targetRoute?.provider;
  const targetModel = targetRoute?.model;
  const targetWire = targetRoute?.wire;
  const localLast = "state" in facts ? null : lastPrefixResponse(facts.history);
  const forkLast =
    "state" in facts || !facts.forkOwner ? null : lastPrefixResponse(facts.forkOwner);
  const history =
    !localLast && thread.originType === "fork"
      ? await loadThreadConversationContext(repos, thread)
      : undefined;
  const last =
    localLast ??
    (forkLast && history?.inherited.turns.some(({ id }) => id === forkLast.turn.id)
      ? forkLast
      : null);
  const response =
    last ??
    (history &&
      (await repos.modelResponses.findLatestForTurns(
        history.inherited.turns.map((turn) => turn.id as TurnId),
      )));
  const lastTurn = last?.turn ?? history?.turns.find(({ id }) => id === response?.turnId);
  const lastBake = lastTurn ? await bakeAt(repos, lastTurn) : null;
  const lastSetup = sentModelSetupSchema.safeParse(response?.requestParams).data;
  const previousRunner = lastTurn?.runnerKind ?? LOOP_RUNNER;
  const previousModel = response
    ? deps.resolveDispatchModel(lastSetup?.modelId ?? response.model)
    : undefined;
  const previousRoute = resolveEffectiveModelRoute({
    runner: previousRunner,
    model: previousModel,
    modelId: lastSetup?.modelId ?? response?.model,
    resolveClaudeModelEndpoint: deps.resolveClaudeModelEndpoint,
    userId: thread.userId,
  });
  const previousSessionId = lastTurn?.externalSessionRef?.sessionId;
  const previousSessionAvailable =
    previousRunner !== "claude" ||
    (previousSessionId !== undefined && Boolean(await deps.hasRunnerSession?.(previousSessionId)));
  const previousCachePartition = lastSetup?.cachePartition ?? FLOW_CACHE_PARTITION;
  const targetCachePartition =
    targetTurnRoute.kind === "byo_loop"
      ? byoCachePartition(targetTurnRoute.credentialId, targetTurnRoute.credentialVersion)
      : FLOW_CACHE_PARTITION;
  const previousWarm =
    previousRoute &&
    previousSessionAvailable &&
    previousRoute.model === response?.model &&
    previousRoute.provider === response.provider &&
    !("state" in facts) &&
    derivePrefixCacheState({
      ...facts,
      nowMs,
      model: previousRoute.model,
      provider: previousRoute.provider,
      cachePartition: previousCachePartition,
      promptCache: previousRoute.promptCache,
      mediaLinkWindowSeconds: lastSetup?.mediaLinkWindowSeconds ?? undefined,
    }).state === "warm";
  const cachePartitionChanged = !!response && previousCachePartition !== targetCachePartition;
  const agentChanged = !!lastBake && !sameAgent(lastBake.agent, candidateAgent);
  const modelChanged =
    !!response && (response.provider !== targetProvider || response.model !== targetModel);
  const effortChanged = !!lastSetup && effort !== lastSetup.resolvedEffort;
  const branch = sinceLastCompaction(activeTurns);
  const ref = branch.findLast((turn) => turn.externalSessionRef)?.externalSessionRef;
  const superseded = !!ref && (await repos.turns.hasSessionBeyond(ref));
  const startDecision = resolveRunnerStart(branch, runner, {
    isSessionSuperseded: () => superseded,
  });
  const sessionUnavailable =
    runner !== LOOP_RUNNER &&
    startDecision.mode === "resume" &&
    !(
      startDecision.sessionId !== undefined &&
      Boolean(await deps.hasRunnerSession?.(startDecision.sessionId))
    );
  const runnerChanged =
    startDecision.mode === "project" && startDecision.reason === "runner_changed";
  const runnerProjected = startDecision.mode === "project" || sessionUnavailable;
  const effortInvalidates = model?.effortInvalidatesCache !== false;
  const cold =
    !previousWarm ||
    agentChanged ||
    modelChanged ||
    cachePartitionChanged ||
    runnerProjected ||
    (effortChanged && effortInvalidates);
  const candidateDiffers =
    agentChanged ||
    modelChanged ||
    effortChanged ||
    runnerChanged ||
    (!!lastSetup &&
      (setup.model !== lastSetup.modelId || (setup.effort ?? null) !== lastSetup.effort));
  const previousWarmSetup =
    previousWarm && candidateDiffers && lastBake?.agent && previousModel
      ? {
          agentSlug: lastBake.agent.slug,
          agentName: lastBake.agent.name,
          definitionRevisionId: lastBake.agent.definitionRevisionId,
          modelId: lastSetup?.modelId ?? previousModel.id,
          modelName:
            deps.offeredModel(lastSetup?.modelId ?? previousModel.id)?.displayName ??
            previousModel.displayName,
          effort: lastSetup?.effort ?? null,
          runnerKind: lastTurn?.runnerKind ?? LOOP_RUNNER,
        }
      : null;

  const reasoningMayDrop =
    response &&
    dropsReasoning({
      previousWire: lastSetup?.wire ?? previousRoute?.wire,
      previousProvider: response.provider,
      targetWire,
      targetProvider,
      effort,
      agentChanged,
      modelChanged,
      effortChanged,
    });
  let contextDegradation: ThreadSwapPreview["contextDegradation"] = "none";
  if (runnerChanged) {
    contextDegradation = "history_converted";
  } else if (reasoningMayDrop) {
    const context = history ?? (await loadThreadConversationContext(repos, thread));
    const effectiveBake = await bakeInEffect(repos, thread, context.turns);
    const active = projectActiveHistory(context.turns, context.blocks, thread, {
      startsNewEpoch: effectiveBake !== null && !sameAgent(effectiveBake.agent, candidateAgent),
    });
    const previouslyStripped =
      (lastSetup?.wire ?? previousModel?.wire) === "anthropic"
        ? reasoningBeforeAgentSwap(context.turns, false)
        : new Set<string>();
    if (
      active.blocks.some(
        ({ blockType, turnId }) =>
          (blockType === "reasoning" || blockType === "thinking") &&
          !previouslyStripped.has(turnId),
      )
    )
      contextDegradation = "reasoning_dropped";
  }
  const rate =
    targetProvider && targetModel
      ? deps.rateSource.findRate(targetProvider, targetModel)
      : undefined;
  const minInputTokens =
    deps.coldCacheWarningMinInputTokens ?? DEFAULT_COLD_CACHE_WARNING_MIN_INPUT_TOKENS;
  const extraCredits =
    targetTurnRoute.billing === "flow_credits" &&
    cold &&
    rate &&
    response &&
    response.inputTokens >= minInputTokens
      ? exactCredits(
          extraInputMillicredits(
            rate.writer,
            response.inputTokens,
            promptCacheRetentionFor(thread.kind) === "long",
            deps.margin,
          ).toString(),
        )
      : 0;
  return {
    cacheState: cold ? "cold" : "warm",
    estimatedExtraInputCredits: extraCredits >= 1 ? Math.round(extraCredits) : null,
    previousWarmSetup,
    contextDegradation,
  };
}

function dropsReasoning(input: {
  previousWire: ModelInfo["wire"] | undefined;
  previousProvider: string;
  targetWire: ModelInfo["wire"] | undefined;
  targetProvider: string | undefined;
  effort: string | null;
  effortChanged: boolean;
  agentChanged: boolean;
  modelChanged: boolean;
}): boolean {
  switch (input.previousWire) {
    case "anthropic":
      return (
        input.targetWire !== "anthropic" ||
        input.targetProvider !== input.previousProvider ||
        (input.effortChanged && input.effort === "none") ||
        input.agentChanged
      );
    case "openai":
    case "gemini":
      return input.modelChanged;
    default:
      return false;
  }
}
