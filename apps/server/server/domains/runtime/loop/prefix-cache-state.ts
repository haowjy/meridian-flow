import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  ModelResponse,
  PrefixCachePredictionReason,
  PrefixCachePredictionState,
  Thread,
  Turn,
} from "@meridian/contracts/threads";
import {
  type ModelInfo,
  type PromptCacheDescriptor,
  type PromptCacheRetention,
  resolvePromptCacheTtlSeconds,
} from "@meridian-flow/runtime/gateway";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import {
  bakeIdAt,
  decodeMediaInclusionMetadata,
  ForkCutoffOwnerNotFoundError,
  findCutoffOwnerThreadId,
  isPromptEpochMetadata,
  loadLocalActivePath,
  type ModelResponseRepository,
  type ThreadRepository,
  type TurnRepository,
  walkLocalAncestors,
} from "../../threads/index.js";
import { FLOW_CACHE_PARTITION } from "./controls/thread-setup.js";
import { linkWindowAt } from "./prompt/media-link-window.js";

function readCachePartition(requestParams: ModelResponse["requestParams"]): string {
  const value =
    requestParams && typeof requestParams === "object" && "cachePartition" in requestParams
      ? requestParams.cachePartition
      : undefined;
  return typeof value === "string" && value.length > 0 ? value : FLOW_CACHE_PARTITION;
}

type CacheHistoryThread = Pick<
  Thread,
  "id" | "kind" | "initialPromptBakeId" | "originType" | "originTurnId" | "activeLeafTurnId"
>;

export function promptCacheRetentionFor(threadKind: Thread["kind"]): PromptCacheRetention {
  return threadKind === "subagent" ? "short" : "long";
}

export function cacheTtlSeconds(
  promptCache: PromptCacheDescriptor | undefined,
  threadKind: Thread["kind"],
): number | null {
  return promptCache
    ? resolvePromptCacheTtlSeconds(promptCache, promptCacheRetentionFor(threadKind))
    : null;
}

const DEFAULT_LINK_WINDOW_SECONDS = 3600;

export function linkWindowSeconds(
  model: Pick<ModelInfo, "promptCache"> | null,
  threadKind: Thread["kind"],
  override?: number,
): number {
  return override ?? cacheTtlSeconds(model?.promptCache, threadKind) ?? DEFAULT_LINK_WINDOW_SECONDS;
}

export function cacheColdAt(
  model: { promptCache?: PromptCacheDescriptor } | null,
  threadKind: Thread["kind"],
  requestStartMs: number,
): number | null {
  const ttl = cacheTtlSeconds(model?.promptCache, threadKind);
  return ttl === null ? null : requestStartMs + ttl * 1_000;
}

export interface PrefixCacheHistory {
  thread: CacheHistoryThread;
  turns: readonly Turn[];
  responses: readonly Pick<
    ModelResponse,
    | "turnId"
    | "sequence"
    | "model"
    | "provider"
    | "requestParams"
    | "requestStartedAt"
    | "inputTokens"
    | "requestMessageCount"
  >[];
}

export type PrefixCacheStateReason = PrefixCachePredictionReason;

export interface PrefixCacheState {
  state: PrefixCachePredictionState;
  reason: PrefixCacheStateReason;
}

export interface DerivePrefixCacheStateInput {
  model: string;
  provider: string;
  cachePartition?: string;
  promptCache?: PromptCacheDescriptor;
  nowMs: number;
  history: PrefixCacheHistory;
  mediaLinkWindowSeconds?: number;
  forkOwner?: PrefixCacheHistory;
}

type LastResponse = PrefixCacheHistory["responses"][number] & { turn: Turn };

export function lastPrefixResponse(history: PrefixCacheHistory): LastResponse | null {
  const turnsById = new Map(history.turns.map((turn) => [turn.id, turn]));
  const responses = history.responses.flatMap((response) => {
    const turn = turnsById.get(response.turnId);
    return turn && turn.role === "assistant" ? [{ ...response, turn }] : [];
  });
  responses.sort(
    (left, right) => left.turn.position - right.turn.position || left.sequence - right.sequence,
  );
  return responses.at(-1) ?? null;
}

function mediaBreaksPrefix(turn: Turn): boolean {
  return (
    decodeMediaInclusionMetadata(turn.metadata)?.breaks.some(
      (entry) => entry.reason === "budget_eviction" || entry.reason === "asset_unavailable",
    ) ?? false
  );
}

function boundaryReason(turn: Turn): PrefixCacheStateReason | null {
  if (turn.role === "compaction") return "compaction";
  if (isPromptEpochMetadata(turn.metadata)) return "prompt_epoch";

  if (mediaBreaksPrefix(turn)) return "media_eviction";
  return null;
}

function boundaryAtOrAfterResponse(
  history: PrefixCacheHistory,
  response: LastResponse,
): PrefixCacheStateReason | null {
  const turns = [...history.turns].sort((left, right) => left.position - right.position);
  for (const turn of turns) {
    if (turn.status !== "complete") continue;
    if (turn.role === "compaction" && turn.position >= response.turn.position) return "compaction";
    if (turn.position > response.turn.position) {
      const boundary = boundaryReason(turn);
      if (boundary) return boundary;
    }
  }
  return null;
}

function responseBakeChanged(history: PrefixCacheHistory, response: LastResponse): boolean {
  const latestTurn = [...history.turns]
    .sort((left, right) => left.position - right.position)
    .at(-1);
  const currentBake = latestTurn
    ? bakeIdAt(history.turns, latestTurn.id, history.thread.initialPromptBakeId)
    : history.thread.initialPromptBakeId;
  const responseBake = bakeIdAt(
    history.turns,
    response.turn.id,
    history.thread.initialPromptBakeId,
  );
  return responseBake !== currentBake;
}

function isForkCutoffCurrent(history: PrefixCacheHistory, cutoffTurnId: string): boolean {
  return history.thread.activeLeafTurnId === cutoffTurnId;
}

function forkBoundary(history: PrefixCacheHistory): PrefixCacheStateReason | null {
  const ordered = [...history.turns].sort((left, right) => left.position - right.position);
  for (const turn of ordered) {
    if (turn.status !== "complete") continue;
    if (turn.role === "compaction") return "compaction";
    const boundary = boundaryReason(turn);
    if (boundary) return boundary;
  }
  return null;
}

function cold(reason: PrefixCacheStateReason): PrefixCacheState {
  return { state: "cold", reason };
}

function unavailable(reason: PrefixCacheStateReason) {
  return { reason, response: null } as const;
}

export function selectReusablePrefixResponse(input: DerivePrefixCacheStateInput) {
  let history = input.history;
  let response = lastPrefixResponse(history);
  if (!response) {
    const boundary = forkBoundary(history);
    if (boundary) return unavailable(boundary);
  }
  if (!response && history.thread.originType === "fork") {
    if (
      !input.forkOwner ||
      !history.thread.originTurnId ||
      !isForkCutoffCurrent(input.forkOwner, history.thread.originTurnId)
    )
      return unavailable("fork_cutoff");
    const cutoffTurnId = history.thread.originTurnId;
    const latestForkTurn = [...history.turns]
      .sort((left, right) => left.position - right.position)
      .at(-1);
    const forkBakeId = latestForkTurn
      ? bakeIdAt(history.turns, latestForkTurn.id, history.thread.initialPromptBakeId)
      : history.thread.initialPromptBakeId;
    if (
      bakeIdAt(input.forkOwner.turns, cutoffTurnId, input.forkOwner.thread.initialPromptBakeId) !==
      forkBakeId
    ) {
      return unavailable("fork_bake_changed");
    }
    const boundary = forkBoundary(history);
    if (boundary) return unavailable(boundary);
    history = input.forkOwner;
    response = lastPrefixResponse(history);
  }

  if (!response) return unavailable("no_response");
  const boundary = boundaryAtOrAfterResponse(history, response);
  if (boundary) return unavailable(boundary);
  // A route or credential-partition switch keeps the model id and empties the cache: a response with no provider reads cold too.
  if (
    response.model !== input.model ||
    response.provider !== input.provider ||
    readCachePartition(response.requestParams) !== (input.cachePartition ?? FLOW_CACHE_PARTITION)
  ) {
    return unavailable("model_changed");
  }
  if (responseBakeChanged(history, response)) return unavailable("prompt_epoch");

  return { response, reason: "reusable_prefix" as const };
}

export function derivePrefixCacheState(input: DerivePrefixCacheStateInput): PrefixCacheState {
  const selected = selectReusablePrefixResponse(input);
  if (!selected.response) return cold(selected.reason);
  const response = selected.response;
  if (cacheTtlSeconds(input.promptCache, input.history.thread.kind) === null)
    return cold("ttl_unknown");
  if (response.requestStartedAt === null) return cold("facts_unavailable");
  const responseTimeMs = Date.parse(response.requestStartedAt);
  if (!Number.isFinite(responseTimeMs) || !Number.isFinite(input.nowMs)) {
    return cold("facts_unavailable");
  }
  const coldAt = cacheColdAt(input, input.history.thread.kind, responseTimeMs);
  if (coldAt !== null && input.nowMs >= coldAt) return cold("ttl_expired");
  if (
    input.mediaLinkWindowSeconds !== undefined &&
    linkWindowAt(responseTimeMs, input.mediaLinkWindowSeconds).startMs !==
      linkWindowAt(input.nowMs, input.mediaLinkWindowSeconds).startMs
  ) {
    return cold("media_link_window");
  }

  return { state: "warm", reason: "reusable_prefix" };
}

export interface PrefixCacheStateServiceDeps {
  repos: {
    threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
    turns: Parameters<typeof loadLocalActivePath>[0] & Pick<TurnRepository, "findById">;
    modelResponses: Pick<ModelResponseRepository, "findLatestForTurns">;
  };
}

export interface PrefixCacheStateRequest {
  threadId: ThreadId;
  throughTurnId?: TurnId;
  model: (Pick<ModelInfo, "id" | "provider"> & { promptCache?: PromptCacheDescriptor }) | null;
  cachePartition?: string;
  now?: Date | number;
  knownLocalTurns?: readonly Turn[];
  mediaLinkWindowSeconds?: number;
}

export function createPrefixCacheStateService(deps: PrefixCacheStateServiceDeps) {
  async function readHistory(
    input: Pick<PrefixCacheStateRequest, "threadId" | "throughTurnId" | "knownLocalTurns">,
  ): Promise<Pick<DerivePrefixCacheStateInput, "history" | "forkOwner"> | PrefixCacheState> {
    const thread = await deps.repos.threads.findByIdIncludingDeleted(input.threadId);
    if (!thread) return cold("facts_unavailable");

    let turns: readonly Turn[];
    if (input.knownLocalTurns) {
      const byId = new Map(input.knownLocalTurns.map((turn) => [turn.id as string, turn]));
      if (input.throughTurnId) {
        if (!byId.has(input.throughTurnId)) return cold("fork_cutoff");
        turns = walkLocalAncestors(byId, input.throughTurnId);
      } else {
        turns =
          thread.activeLeafTurnId && byId.has(thread.activeLeafTurnId)
            ? walkLocalAncestors(byId, thread.activeLeafTurnId)
            : input.knownLocalTurns;
      }
    } else {
      const targetLeaf = input.throughTurnId ?? thread.activeLeafTurnId ?? null;
      turns = targetLeaf ? await loadLocalActivePath(deps.repos.turns, targetLeaf) : [];
      if (input.throughTurnId && !turns.some((turn) => turn.id === input.throughTurnId)) {
        return cold("fork_cutoff");
      }
    }
    const latestResponse =
      turns.length === 0
        ? null
        : await deps.repos.modelResponses.findLatestForTurns(
            turns.map((turn) => turn.id as TurnId),
          );
    const history: PrefixCacheHistory = {
      thread,
      turns,
      responses: latestResponse ? [latestResponse] : [],
    };

    let forkOwner: PrefixCacheHistory | undefined;
    if (thread.originType === "fork" && !latestResponse) {
      let ownerThreadId: ThreadId;
      try {
        ownerThreadId = await findCutoffOwnerThreadId(thread, (turnId) =>
          deps.repos.turns.findById(turnId as Turn["id"]),
        );
      } catch (error) {
        if (error instanceof ForkCutoffOwnerNotFoundError) return cold("fork_cutoff");
        throw error;
      }
      const owner = await deps.repos.threads.findByIdIncludingDeleted(ownerThreadId);
      if (!owner) return cold("facts_unavailable");
      const ownerTurns = owner.activeLeafTurnId
        ? await loadLocalActivePath(deps.repos.turns, owner.activeLeafTurnId)
        : [];
      const ownerResponse =
        ownerTurns.length === 0
          ? null
          : await deps.repos.modelResponses.findLatestForTurns(
              ownerTurns.map((turn) => turn.id as TurnId),
            );
      forkOwner = {
        thread: owner,
        turns: ownerTurns,
        responses: ownerResponse ? [ownerResponse] : [],
      };
    }

    return { history, forkOwner };
  }

  async function readFacts(
    input: PrefixCacheStateRequest,
  ): Promise<DerivePrefixCacheStateInput | PrefixCacheState> {
    if (!input.model) return cold("facts_unavailable");
    const facts = await readHistory(input);
    if ("state" in facts) return facts;
    const nowMs = input.now instanceof Date ? input.now.getTime() : (input.now ?? Date.now());
    return {
      model: input.model.id,
      provider: input.model.provider,
      ...(input.cachePartition === undefined ? {} : { cachePartition: input.cachePartition }),
      promptCache: input.model.promptCache,
      nowMs,
      ...(input.mediaLinkWindowSeconds === undefined
        ? {}
        : { mediaLinkWindowSeconds: input.mediaLinkWindowSeconds }),
      ...facts,
    };
  }
  return {
    readHistory,
    async prefixCacheStateFor(input: PrefixCacheStateRequest): Promise<PrefixCacheState> {
      const facts = await readFacts(input);
      return "state" in facts ? facts : derivePrefixCacheState(facts);
    },
    async reusableResponseFor(input: PrefixCacheStateRequest) {
      const facts = await readFacts(input);
      if ("state" in facts) return null;
      const { response } = selectReusablePrefixResponse(facts);
      return response && response.inputTokens > 0
        ? { inputTokens: response.inputTokens, messageCount: response.requestMessageCount }
        : null;
    },
  };
}

export async function predictPrefixCacheStateBestEffort(
  prefixCacheStateFor: (input: PrefixCacheStateRequest) => Promise<PrefixCacheState>,
  request: PrefixCacheStateRequest,
  logging: { eventSink: EventSink; turnId: TurnId },
): Promise<PrefixCacheState> {
  try {
    return await prefixCacheStateFor(request);
  } catch (cause) {
    emitEvent(logging.eventSink, {
      level: "warn",
      source: "runtime.orchestrator",
      name: "prefix_cache_state.derive_failed",
      correlation: { threadId: request.threadId, turnId: logging.turnId },
      payload: unknownToEventPayload(cause),
    });
    return { state: "cold", reason: "facts_unavailable" };
  }
}
