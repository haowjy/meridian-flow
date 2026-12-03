import type { TurnId } from "@meridian/contracts/runtime";
import type {
  Thread,
  ThreadSwapPreview,
  ThreadSwapPreviewRequest,
} from "@meridian/contracts/threads";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import { BILLING_MARGIN, exactCredits } from "../../billing/index.js";
import type { BoundAgentCatalog } from "../../packages/index.js";
import {
  bakeAt,
  bakeInEffect,
  loadThreadConversationContext,
  type ThreadRepositories,
} from "../../threads/index.js";
import { extraInputMillicredits, type ModelTokenRateSource } from "../costing/pricing.js";
import { projectActiveHistoryWithBakes } from "./compaction/index.js";
import {
  createPrefixCacheStateService,
  derivePrefixCacheState,
  lastPrefixResponse,
  promptCacheRetentionFor,
} from "./prefix-cache-state.js";
import {
  boundAgentIdentity,
  LOOP_RUNNER,
  reasoningBeforeAgentSwap,
  resolvedEffort,
  sameAgent,
  selectThreadAgent,
  sentModelSetupSchema,
} from "./thread-setup.js";

export const DEFAULT_COLD_CACHE_WARNING_MIN_INPUT_TOKENS = 50_000;

export type ThreadSwapPreviewDeps = Omit<
  Parameters<typeof selectThreadAgent>[0],
  "agentCatalog"
> & {
  agentCatalog: Pick<BoundAgentCatalog, "resolvePrimary" | "followRemovedModel">;
  repos: Pick<
    ThreadRepositories,
    "threads" | "turns" | "blocks" | "promptBakes" | "modelResponses"
  >;
  resolveDispatchModel: (id: string | undefined) => ModelInfo | undefined;
  offeredModel: (id: string) => Pick<ModelInfo, "displayName"> | undefined;
  rateSource: ModelTokenRateSource;
  coldCacheWarningMinInputTokens?: number;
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
  const [selected, facts] = await Promise.all([
    selectThreadAgent(deps, thread, candidate.agent, actorId),
    createPrefixCacheStateService({ repos }).readHistory({ threadId }),
  ]);
  const binding = await deps.agentCatalog.followRemovedModel(
    thread.userId,
    thread.projectId,
    candidateThread,
    selected,
    { persist: false },
  );
  const candidateAgent = boundAgentIdentity(binding);
  const model = deps.resolveDispatchModel(binding.configuration.model);
  const effort = resolvedEffort(model, binding.configuration.effort);
  const runner = candidate.runnerKind ?? LOOP_RUNNER;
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
  const previousModel = response
    ? deps.resolveDispatchModel(lastSetup?.modelId ?? response.model)
    : undefined;
  const previousWarm =
    previousModel &&
    previousModel.id === response?.model &&
    previousModel.provider === response.provider &&
    !("state" in facts) &&
    derivePrefixCacheState({
      ...facts,
      nowMs,
      model: previousModel.id,
      provider: previousModel.provider,
      promptCache: previousModel.promptCache,
      mediaLinkWindowSeconds: lastSetup?.mediaLinkWindowSeconds ?? undefined,
    }).state === "warm";
  const agentChanged = !!lastBake && !sameAgent(lastBake.agent, candidateAgent);
  const modelChanged =
    !!response && (response.provider !== model?.provider || response.model !== model?.id);
  const effortChanged = !!lastSetup && effort !== lastSetup.resolvedEffort;
  // The loop is the only persisted runner today.
  const runnerChanged = runner !== LOOP_RUNNER;
  const effortInvalidates =
    (model as (ModelInfo & { effortInvalidatesCache?: boolean }) | undefined)
      ?.effortInvalidatesCache !== false;
  const cold =
    !previousWarm ||
    agentChanged ||
    modelChanged ||
    runnerChanged ||
    (effortChanged && effortInvalidates);
  const candidateDiffers =
    agentChanged ||
    modelChanged ||
    effortChanged ||
    runnerChanged ||
    (!!lastSetup &&
      (binding.configuration.model !== lastSetup.modelId ||
        (binding.configuration.effort ?? null) !== lastSetup.effort));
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
          runnerKind: LOOP_RUNNER,
        }
      : null;

  const reasoningMayDrop =
    response &&
    dropsReasoning({
      previousWire: lastSetup?.wire ?? previousModel?.wire,
      previousProvider: response.provider,
      model,
      effort,
      agentChanged,
      modelChanged,
      effortChanged,
    });
  let contextDegradation: ThreadSwapPreview["contextDegradation"] = "none";
  if (runnerChanged || reasoningMayDrop) {
    const context = history ?? (await loadThreadConversationContext(repos, thread));
    if (
      runnerChanged &&
      context.turns.some((turn) => turn.role === "assistant" && turn.status === "complete")
    ) {
      contextDegradation = "history_converted";
    } else if (reasoningMayDrop) {
      const effectiveBake = await bakeInEffect(repos, thread, context.turns);
      const active = await projectActiveHistoryWithBakes(
        context.turns,
        context.blocks,
        thread,
        repos.promptBakes,
        {
          startsNewEpoch: effectiveBake !== null && !sameAgent(effectiveBake.agent, candidateAgent),
        },
      );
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
  }
  const rate = model && deps.rateSource.findRate(model.provider, model.id);
  const minInputTokens =
    deps.coldCacheWarningMinInputTokens ?? DEFAULT_COLD_CACHE_WARNING_MIN_INPUT_TOKENS;
  const extraCredits =
    cold && rate && response && response.inputTokens >= minInputTokens
      ? exactCredits(
          extraInputMillicredits(
            rate.writer,
            response.inputTokens,
            promptCacheRetentionFor(thread.kind) === "long",
            BILLING_MARGIN,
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
  model: ModelInfo | undefined;
  effort: string | null;
  effortChanged: boolean;
  agentChanged: boolean;
  modelChanged: boolean;
}): boolean {
  switch (input.previousWire) {
    case "anthropic":
      return (
        input.model?.wire !== "anthropic" ||
        input.model.provider !== input.previousProvider ||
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
