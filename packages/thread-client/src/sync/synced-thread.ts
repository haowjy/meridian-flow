import type { FailureOccurrence } from "@meridian/contracts/failures";
import type { Block } from "@meridian/contracts/protocol";
import { compareSeq, parseSeq, type Turn, type TurnStatus } from "@meridian/contracts/protocol";
import type { RunState, ThreadAsk } from "@meridian/contracts/threads";
import { type ChatAsks, EMPTY_CHAT_ASKS, receiveAsks } from "../asks/asks";
import { unheldWriterMessages } from "../run-state/fold-messages";
import {
  INITIAL_RUN_STATE_SLICE,
  type RunStateAction,
  type RunStateSlice,
  reduceRunState,
} from "../run-state/run-state-slice";
import { reconcileSnapshotTurns } from "../turns/reconcile-snapshot-turns";
import type { TurnStore } from "../turns/reduce-turn-event";
import {
  applySnapshotTo,
  dividersAwaitingAnchorIn,
  type EnsureAssistantTurnOptions,
  ensureAssistantTurnIn,
  ensureDividerTurnIn,
  type ForgottenStamps,
  type HeldDividers,
  markForgottenIn,
  patchTurnStatusIn,
  removeTurnsIn,
  type Tombstones,
  type TurnStatusPatch,
  upsertBlockIn,
} from "../turns/turn-ops";
import { isOptimisticTurnId } from "../view/optimistic-turn-id";

export type LiveUsageDelta = {
  inputTokens: number;
  cacheReadTokens: number;
  cacheReportedInputTokens: number;
  cacheReportedCalls: number;
  cacheWriteTokens: number;
  outputTokens: number;
  cacheResets: number;
};

export const EMPTY_LIVE_USAGE_DELTA: LiveUsageDelta = {
  inputTokens: 0,
  cacheReadTokens: 0,
  cacheReportedInputTokens: 0,
  cacheReportedCalls: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  cacheResets: 0,
};

export type InheritedOwnerInfo = {
  threadId: string;
  ref: string;
  title: string | null;
  trashed: boolean;
};

export type OlderHistoryPage = {
  localTurns: readonly Turn[];
  inheritedTurns: readonly Turn[];
  inheritedOwnerByTurnId: ReadonlyMap<string, string>;
  owners: readonly InheritedOwnerInfo[];
  hasOlderTurns: boolean;
  olderCursor: string | null;
};

export type SyncedThread = {
  unavailable: FailureOccurrence | null;
  turns: Turn[];
  tombstones: Tombstones;
  dividers: HeldDividers;
  forgotten: ForgottenStamps;
  floor: string | null;
  durableCursor: string | null;
  deliveryCursor: string | null;
  replayGapThrough: string | null;
  eventsApplied: number;
  runState: RunStateSlice;
  asks: ChatAsks;
  liveUsageDelta: LiveUsageDelta;
  hasOlderTurns: boolean;
  olderCursor: string | null;
  olderTurnsFailed: boolean;
  olderPagesLoaded: number;
  inheritedTurns: Turn[];
  inheritedOwnerByTurnId: ReadonlyMap<string, string>;
  inheritedOwners: ReadonlyMap<string, InheritedOwnerInfo>;
};

const EMPTY_OWNER_BY_TURN: ReadonlyMap<string, string> = new Map();
const EMPTY_OWNERS: ReadonlyMap<string, InheritedOwnerInfo> = new Map();

export const EMPTY_SYNCED_THREAD: SyncedThread = {
  unavailable: null,
  turns: [],
  tombstones: new Map(),
  dividers: new Map(),
  forgotten: new Map(),
  floor: null,
  durableCursor: null,
  deliveryCursor: null,
  replayGapThrough: null,
  eventsApplied: 0,
  runState: INITIAL_RUN_STATE_SLICE,
  asks: EMPTY_CHAT_ASKS,
  liveUsageDelta: EMPTY_LIVE_USAGE_DELTA,
  hasOlderTurns: false,
  olderCursor: null,
  olderTurnsFailed: false,
  olderPagesLoaded: 0,
  inheritedTurns: [],
  inheritedOwnerByTurnId: EMPTY_OWNER_BY_TURN,
  inheritedOwners: EMPTY_OWNERS,
};

export type ReadFacts = {
  turns: Turn[];
  asks: readonly ThreadAsk[];
  nextSeq: string;
  runningTurnId: string | null;
  runState: RunState;
  hasOlderTurns?: boolean;
  olderCursor?: string | null;
  olderTurnsFailed?: boolean;
  inherited?: {
    turns: readonly Turn[];
    ownerByTurnId: Record<string, string>;
    owners: readonly InheritedOwnerInfo[];
  };
};

export function acceptsSnapshot(synced: SyncedThread, nextSeq: string): boolean {
  if (parseSeq(nextSeq) === null) return false;
  return (
    (synced.floor === null || compareSeq(nextSeq, synced.floor) >= 0) &&
    (synced.replayGapThrough === null || compareSeq(nextSeq, synced.replayGapThrough) > 0)
  );
}

export function raiseDeliveryCursor(synced: SyncedThread, seq: string): SyncedThread {
  if (parseSeq(seq) === null) return synced;
  if (synced.deliveryCursor !== null && compareSeq(seq, synced.deliveryCursor) <= 0) return synced;
  return { ...synced, deliveryCursor: seq };
}

export function applyRead(synced: SyncedThread, read: ReadFacts): SyncedThread | null {
  const { nextSeq } = read;
  if (!acceptsSnapshot(synced, nextSeq)) return null;
  const applied = applySnapshotTo(synced, read.turns, nextSeq);
  const reconciledWindow = reconcileSnapshotTurns(synced.turns, applied.turns, {
    runningTurnId: read.runningTurnId,
  });
  // If this read is a windowed snapshot and the user already paged older local turns,
  // preserve those older local turns ahead of the reconciled window.
  let turns = reconciledWindow;
  if (read.hasOlderTurns && synced.olderPagesLoaded > 0 && applied.turns.length > 0) {
    const windowIds = new Set(reconciledWindow.map((t) => t.id));
    const oldestWindowPos = applied.turns[0]?.position ?? Number.POSITIVE_INFINITY;
    const preservedOlder = synced.turns.filter(
      (t) => !windowIds.has(t.id) && t.position > 0 && t.position < oldestWindowPos,
    );
    if (preservedOlder.length > 0) {
      turns = [...preservedOlder, ...reconciledWindow];
    }
  }
  const awaitingAdmission = synced.turns.some((turn) => isOptimisticTurnId(turn.id));
  const coveredSeq = (BigInt(nextSeq) - 1n).toString();
  const durableCursor =
    BigInt(nextSeq) > 0n &&
    (synced.durableCursor === null || compareSeq(coveredSeq, synced.durableCursor) > 0)
      ? coveredSeq
      : synced.durableCursor;

  // Initialize pagination and fork inherited window from snapshot when no older pages have been paged yet.
  const keepPagedHistory = synced.olderPagesLoaded > 0;
  const hasOlderTurns = keepPagedHistory ? synced.hasOlderTurns : (read.hasOlderTurns ?? false);
  const olderCursor = keepPagedHistory ? synced.olderCursor : (read.olderCursor ?? null);
  const olderTurnsFailed = keepPagedHistory
    ? synced.olderTurnsFailed
    : (read.olderTurnsFailed ?? false);

  let inheritedTurns = synced.inheritedTurns;
  let inheritedOwnerByTurnId = synced.inheritedOwnerByTurnId;
  let inheritedOwners = synced.inheritedOwners;
  if (!keepPagedHistory && read.inherited) {
    inheritedTurns = [...read.inherited.turns];
    inheritedOwnerByTurnId = new Map(Object.entries(read.inherited.ownerByTurnId));
    const owners = new Map<string, InheritedOwnerInfo>();
    for (const owner of read.inherited.owners) owners.set(owner.threadId, owner);
    inheritedOwners = owners;
  } else if (read.inherited?.owners.length && synced.inheritedOwners.size === 0) {
    const owners = new Map<string, InheritedOwnerInfo>();
    for (const owner of read.inherited.owners) owners.set(owner.threadId, owner);
    inheritedOwners = owners;
  }

  return {
    ...synced,
    turns,
    tombstones: awaitingAdmission ? synced.tombstones : applied.tombstones,
    dividers: applied.dividers,
    floor: nextSeq,
    replayGapThrough: null,
    durableCursor,
    runState: reduceRunState(synced.runState, { type: "history", runState: read.runState }),
    asks: receiveAsks(synced.asks, read.asks),
    liveUsageDelta: EMPTY_LIVE_USAGE_DELTA,
    hasOlderTurns,
    olderCursor,
    olderTurnsFailed,
    inheritedTurns,
    inheritedOwnerByTurnId,
    inheritedOwners,
  };
}

export function prependOlderTurns(synced: SyncedThread, page: OlderHistoryPage): SyncedThread {
  let turns = synced.turns;
  if (page.localTurns.length > 0) {
    const existingIds = new Set(synced.turns.map((t) => t.id));
    const added = page.localTurns.filter((t) => !existingIds.has(t.id));
    if (added.length > 0) turns = [...added, ...synced.turns];
  }

  let inheritedTurns = synced.inheritedTurns;
  let inheritedOwnerByTurnId = synced.inheritedOwnerByTurnId;
  if (page.inheritedTurns.length > 0) {
    const existingInherited = new Set(synced.inheritedTurns.map((t) => t.id));
    const addedInherited = page.inheritedTurns.filter((t) => !existingInherited.has(t.id));
    if (addedInherited.length > 0) {
      inheritedTurns = [...addedInherited, ...synced.inheritedTurns];
      const nextOwnersByTurn = new Map(synced.inheritedOwnerByTurnId);
      for (const [turnId, ownerId] of page.inheritedOwnerByTurnId) {
        nextOwnersByTurn.set(turnId, ownerId);
      }
      inheritedOwnerByTurnId = nextOwnersByTurn;
    }
  }

  let inheritedOwners = synced.inheritedOwners;
  if (page.owners.length > 0) {
    const nextOwners = new Map(synced.inheritedOwners);
    let changed = false;
    for (const owner of page.owners) {
      if (!nextOwners.has(owner.threadId)) {
        nextOwners.set(owner.threadId, owner);
        changed = true;
      }
    }
    if (changed) inheritedOwners = nextOwners;
  }

  return {
    ...synced,
    turns,
    inheritedTurns,
    inheritedOwnerByTurnId,
    inheritedOwners,
    hasOlderTurns: page.hasOlderTurns,
    olderCursor: page.olderCursor,
    olderTurnsFailed: false,
    olderPagesLoaded: synced.olderPagesLoaded + 1,
  };
}

export function addLiveUsage(
  synced: SyncedThread,
  usage: {
    inputTokens?: number | null;
    outputTokens?: number | null;
    cacheReadTokens?: number | null;
    cacheWriteTokens?: number | null;
  },
): SyncedThread {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  const cacheReadTokens = usage.cacheReadTokens;
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
  const prev = synced.liveUsageDelta;
  return {
    ...synced,
    liveUsageDelta: {
      inputTokens: prev.inputTokens + inputTokens,
      outputTokens: prev.outputTokens + outputTokens,
      cacheReadTokens: prev.cacheReadTokens + (cacheReadTokens ?? 0),
      cacheReportedInputTokens:
        prev.cacheReportedInputTokens +
        (cacheReadTokens !== null && cacheReadTokens !== undefined ? inputTokens : 0),
      cacheReportedCalls:
        prev.cacheReportedCalls +
        (cacheReadTokens !== null && cacheReadTokens !== undefined ? 1 : 0),
      cacheWriteTokens: prev.cacheWriteTokens + cacheWriteTokens,
      cacheResets: prev.cacheResets,
    },
  };
}

export function missing(synced: SyncedThread): boolean {
  if (dividersAwaitingAnchorIn(synced).length > 0) return true;
  const { record } = synced.runState.view;
  if (!record) return false;
  const held = new Set(synced.turns.map((turn) => turn.id));
  if (unheldWriterMessages(record, (id) => held.has(id)).length > 0) return true;
  // A cancelled autocompaction or settled handoff brief emits no RUN_FINISHED, so when
  // execution is idle while a non-optimistic turn is still pending/streaming, refresh to settle it.
  if (
    record.execution === null &&
    synced.turns.some(
      (turn) =>
        !isOptimisticTurnId(turn.id) &&
        turn.role !== "user" &&
        (turn.status === "pending" || turn.status === "streaming"),
    )
  ) {
    return true;
  }
  return false;
}

export function acceptDurableBlockSeq(synced: SyncedThread, seq: string): SyncedThread | null {
  if (parseSeq(seq) === null) return null;
  if (synced.durableCursor !== null && compareSeq(seq, synced.durableCursor) <= 0) return null;
  const nextFloor = (BigInt(seq) + 1n).toString();
  return {
    ...synced,
    durableCursor: seq,
    floor: synced.floor && compareSeq(synced.floor, nextFloor) > 0 ? synced.floor : nextFloor,
  };
}

export function updateAsks(
  synced: SyncedThread,
  change: (asks: ChatAsks) => ChatAsks,
): SyncedThread {
  const asks = change(synced.asks);
  return asks === synced.asks ? synced : { ...synced, asks };
}

export function receiveRunState(synced: SyncedThread, action: RunStateAction): SyncedThread {
  const runState = reduceRunState(synced.runState, action);
  return runState === synced.runState ? synced : { ...synced, runState };
}

export function appendLocalUserTurn(synced: SyncedThread, turn: Turn): SyncedThread {
  return { ...synced, turns: [...synced.turns, turn] };
}

export function upsertServerTurn(synced: SyncedThread, turn: Turn): SyncedThread {
  if (synced.tombstones.has(turn.id)) return synced;
  const index = synced.turns.findIndex((existing) => existing.id === turn.id);
  if (index >= 0) {
    const existing = synced.turns[index];
    if (!existing) return synced;
    const merged: Turn =
      turn.role === "user"
        ? { ...turn, blocks: turn.blocks.length > 0 ? turn.blocks : existing.blocks }
        : {
            ...existing,
            position: turn.position,
            prevTurnId: turn.prevTurnId,
            origin: turn.origin,
            writeMode: turn.writeMode,
            metadata: turn.metadata ?? existing.metadata,
            executionId: turn.executionId ?? existing.executionId,
            reservedForUserTurnIds:
              turn.reservedForUserTurnIds.length > 0
                ? turn.reservedForUserTurnIds
                : existing.reservedForUserTurnIds,
          };
    const nextTurns = synced.turns.slice();
    nextTurns[index] = merged;
    return { ...synced, turns: nextTurns };
  }
  return { ...synced, turns: [...synced.turns, turn] };
}

export function acknowledgeAdmission(
  synced: SyncedThread,
  optimisticTurnId: string,
  serverTurnId: string,
  snapshotFloorNextSeq: string,
  completedAt: string,
): SyncedThread {
  const raised =
    synced.floor === null || BigInt(snapshotFloorNextSeq) > BigInt(synced.floor)
      ? { ...synced, floor: BigInt(snapshotFloorNextSeq).toString() }
      : synced;
  if (optimisticTurnId === serverTurnId || !isOptimisticTurnId(optimisticTurnId)) return raised;
  const { turns } = raised;
  const optimisticTurn = turns.find((turn) => turn.id === optimisticTurnId);
  if (optimisticTurn?.role !== "user") return raised;

  const handedBack = raised.tombstones.has(serverTurnId);
  const hasServerTurn = handedBack || turns.some((turn) => turn.id === serverTurnId);
  const nextTurns = turns
    .filter((turn) => !(hasServerTurn && turn.id === optimisticTurnId))
    .map((turn) => {
      if (turn.id === optimisticTurnId) {
        return {
          ...turn,
          id: serverTurnId,
          status: "complete" as const,
          completedAt: turn.completedAt ?? completedAt,
          blocks: turn.blocks.map((block) => ({ ...block, turnId: serverTurnId })),
        };
      }
      if (turn.prevTurnId === optimisticTurnId) return { ...turn, prevTurnId: serverTurnId };
      return turn;
    });
  return { ...raised, turns: nextTurns };
}

export function removeLocalUserTurn(synced: SyncedThread, turnId: string): SyncedThread {
  const turns = synced.turns.filter((turn) => turn.id !== turnId);
  return turns.length === synced.turns.length ? synced : { ...synced, turns };
}

export function patchTurnStatus(
  synced: SyncedThread,
  turnId: string,
  status: TurnStatus,
  patch?: TurnStatusPatch,
): SyncedThread {
  const turns = patchTurnStatusIn(synced.turns, turnId, status, patch);
  return turns ? { ...synced, turns } : synced;
}

export function removeTurns(
  synced: SyncedThread,
  ids: readonly string[],
  seq: string,
): SyncedThread {
  const next = removeTurnsIn(synced, ids, seq);
  return { ...synced, turns: next.turns, tombstones: next.tombstones };
}

export function markForgotten(
  synced: SyncedThread,
  ids: readonly string[],
  byTurnId: string,
): SyncedThread {
  const next = markForgottenIn(synced, ids, byTurnId);
  return { ...synced, turns: next.turns, forgotten: next.forgotten };
}

export function pruneStreamingTail(synced: SyncedThread): SyncedThread {
  const turns = synced.turns.filter(
    (turn) => !(turn.role === "assistant" && turn.status === "streaming"),
  );
  return turns.length === synced.turns.length ? synced : { ...synced, turns };
}

export type SyncedCell = {
  get(threadId: string): SyncedThread | undefined;
  set(threadId: string, next: SyncedThread): void;
};

export type SyncedTurnStoreOptions = {
  cell: SyncedCell;
  now: () => string;
  onTurnEnsured?(threadId: string, turnId: string): void;
  onStatusPatched?(threadId: string, turnId: string, status: TurnStatus, before: Turn): void;
  invalidateThreadSnapshot?(threadId: string): void;
};

export function syncedTurnStore(options: SyncedTurnStoreOptions): TurnStore {
  const { cell, now } = options;
  const read = (threadId: string) => cell.get(threadId) ?? EMPTY_SYNCED_THREAD;
  const write = (threadId: string, next: SyncedThread) => {
    if (next !== read(threadId)) cell.set(threadId, next);
  };
  return {
    turns: (threadId) => cell.get(threadId)?.turns,

    ensureAssistantTurn(threadId: string, turnId: string, opts?: EnsureAssistantTurnOptions) {
      const synced = read(threadId);
      const result = ensureAssistantTurnIn(synced.turns, threadId, turnId, now(), opts);
      if (result.kind === "rejected") return;
      if (result.turns !== synced.turns) write(threadId, { ...synced, turns: result.turns });
      options.onTurnEnsured?.(threadId, turnId);
    },

    ensureDividerTurn(threadId: string, turn: Turn, seq: string) {
      const synced = read(threadId);
      const held = { turns: synced.turns, dividers: synced.dividers };
      const next = ensureDividerTurnIn(held, turn, seq);
      if (next === held) return;
      write(threadId, { ...synced, turns: next.turns, dividers: next.dividers });
    },

    upsertAssistantBlock(threadId: string, turnId: string, block: Block) {
      const synced = read(threadId);
      const turns = upsertBlockIn(synced.turns, turnId, block);
      if (turns) write(threadId, { ...synced, turns });
    },

    invalidateThreadSnapshot: options.invalidateThreadSnapshot,

    patchTurnStatus(threadId, turnId, status, patch) {
      const synced = read(threadId);
      const before = synced.turns.find((turn) => turn.id === turnId);
      if (!before) return;
      write(threadId, patchTurnStatus(synced, turnId, status, patch));
      options.onStatusPatched?.(threadId, turnId, status, before);
    },

    removeTurns(threadId, ids, seq) {
      write(threadId, removeTurns(read(threadId), ids, seq));
    },

    markForgotten(threadId, ids, byTurnId) {
      write(threadId, markForgotten(read(threadId), ids, byTurnId));
    },

    receiveAsk(threadId, ask) {
      write(
        threadId,
        updateAsks(read(threadId), (asks) => receiveAsks(asks, [ask])),
      );
    },

    bumpEventsApplied(threadId) {
      const synced = read(threadId);
      const eventsApplied = synced.eventsApplied + 1;
      write(threadId, { ...synced, eventsApplied });
      return eventsApplied;
    },
  };
}
