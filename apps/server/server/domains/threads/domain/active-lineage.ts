import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { isClosingRow, type Thread, type Turn } from "@meridian/contracts/threads";
import type { ThreadRepository, TurnRepository } from "../ports/repositories.js";
import { type TURN_GRAPH, turnGraph } from "../ports/turn-graph.js";

export type ThreadConversationContextErrorCode =
  | "missing_cutoff_turn"
  | "missing_cutoff_owner"
  | "cutoff_not_in_transcript"
  | "fork_cycle";

export class ThreadConversationContextError extends Error {
  constructor(
    readonly code: ThreadConversationContextErrorCode,
    readonly threadId: string,
    readonly originTurnId: string | null,
  ) {
    super(
      code === "missing_cutoff_turn"
        ? `Fork ${threadId} has no cutoff turn`
        : code === "missing_cutoff_owner"
          ? `Fork ${threadId} cutoff turn ${originTurnId} has no owning thread`
          : code === "cutoff_not_in_transcript"
            ? `Fork ${threadId} cutoff turn ${originTurnId} is absent from its owner's transcript`
            : `Fork history contains a cycle at thread ${threadId}`,
    );
    this.name = "ThreadConversationContextError";
  }
}

export interface ActiveLineageDeps {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  turns: Pick<TurnRepository, typeof TURN_GRAPH | "listHandedBackIds">;
}

export interface ActiveLineagePart {
  raw: Turn[];
  live: Turn[];
  conversation: Turn[];
}

export interface ActiveLineage {
  rawPath: Turn[];
  livePath: Turn[];
  conversationPath: Turn[];
  forgottenIds: ReadonlySet<string>;
  inherited: ActiveLineagePart;
  local: ActiveLineagePart;
}

/**
 * Walk `prevTurnId` from `leafTurnId` back to the local root, returning turns chronologically
 * (root -> leaf). Guards against cycles.
 */
export function walkLocalAncestors(
  turnsById: ReadonlyMap<string, Turn>,
  leafTurnId: TurnId | null | undefined,
): Turn[] {
  if (!leafTurnId) return [];
  const chain: Turn[] = [];
  const seen = new Set<string>();
  let cursorId: string | null = leafTurnId;
  while (cursorId && !seen.has(cursorId)) {
    const turn = turnsById.get(cursorId);
    if (!turn) break;
    seen.add(cursorId);
    chain.push(turn);
    cursorId = turn.prevTurnId ?? null;
  }
  chain.reverse();
  return chain;
}

/**
 * Per-path forgetting rule (§3.2): a turn `F` on non-handed-back path `P` is forgotten on `P`
 * iff `F.forgottenBy != null` and any of:
 * 1. `F.forgottenBy === F.id` (self-forgotten),
 * 2. `P` contains `F.forgottenBy`, or
 * 3. `P` contains a same-thread closing turn `X` after `F`.
 */
export function forgottenIdsOnPath(livePath: readonly Turn[]): ReadonlySet<string> {
  const liveIds = new Set(livePath.map((turn) => turn.id as string));
  const forgotten = new Set<string>();
  const seenClosingByThread = new Set<string>();
  for (let i = livePath.length - 1; i >= 0; i -= 1) {
    const turn = livePath[i];
    if (!turn) continue;
    if (
      turn.forgottenBy != null &&
      (turn.forgottenBy === turn.id ||
        liveIds.has(turn.forgottenBy) ||
        seenClosingByThread.has(turn.threadId))
    ) {
      forgotten.add(turn.id);
    }
    if (isClosingRow(turn)) {
      seenClosingByThread.add(turn.threadId);
    }
  }
  return forgotten;
}

/** Load local ancestors of `leafTurnId` within `threadId` in chronological order (root -> leaf). */
export async function loadLocalActivePath(
  turns: Pick<TurnRepository, typeof TURN_GRAPH>,
  threadId: ThreadId,
  leafTurnId: TurnId | null | undefined,
): Promise<Turn[]> {
  if (!leafTurnId) return [];
  const graph = turnGraph(turns);
  if (graph.listAncestors) {
    const ancestors = await graph.listAncestors(leafTurnId);
    return ancestors.filter((turn) => turn.threadId === threadId);
  }
  const all = await graph.listByThread(threadId);
  const byId = new Map(all.map((turn) => [turn.id as string, turn]));
  return walkLocalAncestors(byId, leafTurnId);
}

async function loadRawSegmentChain(
  deps: ActiveLineageDeps,
  thread: Thread,
  leafTurnId: TurnId | null | undefined,
  visiting: ReadonlySet<ThreadId>,
): Promise<{
  inheritedRaw: Turn[];
  localRaw: Turn[];
  handedBack: Set<string>;
}> {
  const threadId = thread.id as ThreadId;
  if (visiting.has(threadId)) {
    throw new ThreadConversationContextError("fork_cycle", thread.id, thread.originTurnId ?? null);
  }
  const nextVisiting = new Set(visiting);
  nextVisiting.add(threadId);

  const [localRaw, localHandedBack] = await Promise.all([
    loadLocalActivePath(deps.turns, threadId, leafTurnId),
    deps.turns.listHandedBackIds(threadId),
  ]);
  const handedBack = new Set(localHandedBack);

  if (thread.originType !== "fork") {
    return { inheritedRaw: [], localRaw, handedBack };
  }

  const originTurnId = thread.originTurnId;
  if (!originTurnId) {
    throw new ThreadConversationContextError("missing_cutoff_turn", thread.id, null);
  }
  const originTurn = await turnGraph(deps.turns).findById(originTurnId as TurnId);
  if (!originTurn) {
    throw new ThreadConversationContextError("missing_cutoff_turn", thread.id, originTurnId);
  }
  const sourceThread = await deps.threads.findByIdIncludingDeleted(originTurn.threadId as ThreadId);
  if (!sourceThread) {
    throw new ThreadConversationContextError("missing_cutoff_owner", thread.id, originTurnId);
  }

  const source = await loadRawSegmentChain(
    deps,
    sourceThread,
    originTurnId as TurnId,
    nextVisiting,
  );
  const sourceRaw = [...source.inheritedRaw, ...source.localRaw];
  if (!sourceRaw.some((turn) => turn.id === originTurnId)) {
    throw new ThreadConversationContextError("cutoff_not_in_transcript", thread.id, originTurnId);
  }
  for (const id of source.handedBack) handedBack.add(id);

  return {
    inheritedRaw: sourceRaw,
    localRaw,
    handedBack,
  };
}

function buildActiveLineage(
  inheritedRaw: Turn[],
  localRaw: Turn[],
  handedBack: ReadonlySet<string>,
): ActiveLineage {
  const rawPath = [...inheritedRaw, ...localRaw];
  const inheritedLive = inheritedRaw.filter((turn) => !handedBack.has(turn.id));
  const localLive = localRaw.filter((turn) => !handedBack.has(turn.id));
  const livePath = [...inheritedLive, ...localLive];
  const forgottenIds = forgottenIdsOnPath(livePath);
  const inheritedConversation = inheritedLive.filter((turn) => !forgottenIds.has(turn.id));
  const localConversation = localLive.filter((turn) => !forgottenIds.has(turn.id));
  const conversationPath = [...inheritedConversation, ...localConversation];
  return {
    rawPath,
    livePath,
    conversationPath,
    forgottenIds,
    inherited: { raw: inheritedRaw, live: inheritedLive, conversation: inheritedConversation },
    local: { raw: localRaw, live: localLive, conversation: localConversation },
  };
}

/**
 * Walk `parent_turn_id` from `leafTurnId` (default: `thread.activeLeafTurnId`) to the root of
 * `thread`, recursively following `thread.originTurnId` across forks.
 */
export async function loadActiveLineage(
  deps: ActiveLineageDeps,
  thread: Thread,
  leafTurnId?: TurnId | null,
): Promise<ActiveLineage> {
  if (leafTurnId) {
    const target = await turnGraph(deps.turns).findById(leafTurnId);
    if (!target) {
      throw new ThreadConversationContextError("cutoff_not_in_transcript", thread.id, leafTurnId);
    }
    if (target.threadId === thread.id) {
      const { inheritedRaw, localRaw, handedBack } = await loadRawSegmentChain(
        deps,
        thread,
        leafTurnId,
        new Set(),
      );
      if (!localRaw.some((turn) => turn.id === leafTurnId)) {
        throw new ThreadConversationContextError("cutoff_not_in_transcript", thread.id, leafTurnId);
      }
      return buildActiveLineage(inheritedRaw, localRaw, handedBack);
    }
    // `leafTurnId` belongs to a fork ancestor: walk the fork's lineage and clip at `leafTurnId`.
    const { inheritedRaw, handedBack } = await loadRawSegmentChain(
      deps,
      thread,
      thread.activeLeafTurnId ?? null,
      new Set(),
    );
    const cutoffIndex = inheritedRaw.findIndex((turn) => turn.id === leafTurnId);
    if (cutoffIndex < 0) {
      throw new ThreadConversationContextError("cutoff_not_in_transcript", thread.id, leafTurnId);
    }
    return buildActiveLineage(inheritedRaw.slice(0, cutoffIndex + 1), [], handedBack);
  }

  const freshLeaf =
    leafTurnId === undefined
      ? (await deps.threads.findByIdIncludingDeleted(thread.id as ThreadId))?.activeLeafTurnId
      : undefined;
  const effectiveLeaf = leafTurnId === null ? null : (freshLeaf ?? thread.activeLeafTurnId ?? null);
  const { inheritedRaw, localRaw, handedBack } = await loadRawSegmentChain(
    deps,
    thread,
    effectiveLeaf,
    new Set(),
  );
  return buildActiveLineage(inheritedRaw, localRaw, handedBack);
}

/**
 * Returns true if `turnId` lies on `thread`'s active lineage (from `thread.activeLeafTurnId`
 * back through ancestors and forks). Used under the thread lock by run-state, finalizer, and
 * report publication.
 */
export async function isOnActiveLineage(
  deps: ActiveLineageDeps,
  thread: Thread,
  turnId: TurnId,
): Promise<boolean> {
  if (thread.activeLeafTurnId === turnId) return true;
  const local = await loadLocalActivePath(
    deps.turns,
    thread.id as ThreadId,
    thread.activeLeafTurnId ?? null,
  );
  if (local.some((turn) => turn.id === turnId)) return true;
  if (thread.originType !== "fork") return false;
  try {
    const lineage = await loadActiveLineage(deps, thread);
    return lineage.rawPath.some((turn) => turn.id === turnId);
  } catch (error) {
    if (error instanceof ThreadConversationContextError) return false;
    throw error;
  }
}
