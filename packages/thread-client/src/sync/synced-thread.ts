import type { FailureOccurrence } from "@meridian/contracts/failures";
import type { Block } from "@meridian/contracts/protocol";
import {
  compareSeq,
  parseSeq,
  type Turn,
  type TurnStatus,
  type UsageEventValue,
} from "@meridian/contracts/protocol";
import type { RunState, ThreadAsk, ThreadUsage } from "@meridian/contracts/threads";
import { type ChatAsks, EMPTY_CHAT_ASKS, receiveAsks } from "../asks/asks";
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
  trimTurnsAfterParent,
  upsertBlockIn,
} from "../turns/turn-ops";
import { isOptimisticTurnId } from "../view/optimistic-turn-id";

export type InheritedOwnerInfo = {
  threadId: string;
  ref: string;
  title: string | null;
  trashed: boolean;
};

export type OlderTurnsStatus = "exhausted" | "more" | "loading" | "failed";

export type OlderTurnsState = {
  status: OlderTurnsStatus;
  cursor: string | null;
};

export const EMPTY_OLDER_TURNS: OlderTurnsState = {
  status: "exhausted",
  cursor: null,
};

export type PagedTurnEntry = {
  turn: Turn;
  ownerThreadId: string;
};

export type OlderHistoryPage = {
  entries: readonly PagedTurnEntry[];
  owners: readonly InheritedOwnerInfo[];
  hasMore: boolean;
  nextCursor: string | null;
};

export type OptimisticTurnEntry = {
  turn: Turn;
  editOfTurnId?: string;
};

export type SyncedThread = {
  unavailable: FailureOccurrence | null;
  serverTurns: Turn[];
  optimisticTurns: readonly OptimisticTurnEntry[];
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
  threadUsage: ThreadUsage | null;
  older: OlderTurnsState;
  pagedPrefix: readonly PagedTurnEntry[];
  pagedOwners: ReadonlyMap<string, InheritedOwnerInfo>;
};

const EMPTY_OWNERS: ReadonlyMap<string, InheritedOwnerInfo> = new Map();

export const EMPTY_SYNCED_THREAD: SyncedThread = {
  unavailable: null,
  serverTurns: [],
  optimisticTurns: [],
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
  threadUsage: null,
  older: EMPTY_OLDER_TURNS,
  pagedPrefix: [],
  pagedOwners: EMPTY_OWNERS,
};

function editOverlay(visible: readonly Turn[], targetIndex: number, turn: Turn): Turn {
  const target = visible[targetIndex];
  if (!target) return turn;
  const prevTurnId =
    target.prevTurnId !== undefined
      ? target.prevTurnId
      : targetIndex > 0
        ? (visible[targetIndex - 1]?.id ?? null)
        : null;
  const baseSiblings = target.siblingIds.length > 0 ? target.siblingIds : [target.id];
  const siblingIds = baseSiblings.includes(turn.id) ? baseSiblings : [...baseSiblings, turn.id];
  return { ...turn, prevTurnId, siblingIds };
}

export function projectVisibleTurns(
  serverTurns: Turn[],
  optimisticTurns: readonly OptimisticTurnEntry[],
): Turn[] {
  if (optimisticTurns.length === 0) return serverTurns;
  let visible = [...serverTurns];
  for (const { turn, editOfTurnId } of optimisticTurns) {
    // Only in-flight edits truncate the active branch; a rejected ("error") edit
    // leaves the authoritative branch intact so later messages and server turns
    // are never hidden while its send-failed card remains visible.
    if (editOfTurnId && turn.status !== "error") {
      const targetIndex = visible.findIndex((candidate) => candidate.id === editOfTurnId);
      if (targetIndex >= 0) {
        visible = [...visible.slice(0, targetIndex), editOverlay(visible, targetIndex, turn)];
      } else {
        visible.push(turn);
      }
    } else {
      visible.push(turn);
    }
  }
  return visible;
}

const visibleTurnsCache = new WeakMap<Turn[], WeakMap<readonly OptimisticTurnEntry[], Turn[]>>();

export function visibleTurns(synced: SyncedThread): Turn[] {
  if (synced.optimisticTurns.length === 0) return synced.serverTurns;
  let byOptimistic = visibleTurnsCache.get(synced.serverTurns);
  if (!byOptimistic) {
    byOptimistic = new WeakMap();
    visibleTurnsCache.set(synced.serverTurns, byOptimistic);
  }
  let cached = byOptimistic.get(synced.optimisticTurns);
  if (!cached) {
    cached = projectVisibleTurns(synced.serverTurns, synced.optimisticTurns);
    byOptimistic.set(synced.optimisticTurns, cached);
  }
  return cached;
}

export function findServerTurn(synced: SyncedThread, turnId: string): Turn | undefined {
  return (
    synced.serverTurns.find((turn) => turn.id === turnId) ??
    synced.pagedPrefix.find((entry) => entry.turn.id === turnId)?.turn
  );
}

export type ReadFacts = {
  turns: Turn[];
  asks: readonly ThreadAsk[];
  nextSeq: string;
  runningTurnId: string | null;
  runState: RunState;
  threadUsage?: ThreadUsage;
  hasOlderTurns?: boolean;
  olderCursor?: string | null;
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
  const serverTurns = reconcileSnapshotTurns(synced.serverTurns, applied.turns, {
    runningTurnId: read.runningTurnId,
  });
  const awaitingAdmission = synced.optimisticTurns.length > 0;
  const coveredSeq = (BigInt(nextSeq) - 1n).toString();
  const durableCursor =
    BigInt(nextSeq) > 0n &&
    (synced.durableCursor === null || compareSeq(coveredSeq, synced.durableCursor) > 0)
      ? coveredSeq
      : synced.durableCursor;

  const prefixLocked = synced.pagedPrefix.length > 0;
  const older: OlderTurnsState =
    prefixLocked || synced.older.status === "loading"
      ? synced.older
      : read.hasOlderTurns && read.olderCursor
        ? { status: "more", cursor: read.olderCursor }
        : EMPTY_OLDER_TURNS;

  let pagedPrefix = synced.pagedPrefix;
  let pagedOwners = synced.pagedOwners;
  if (!prefixLocked && read.inherited) {
    pagedPrefix = read.inherited.turns.map((turn) => ({
      turn,
      ownerThreadId: read.inherited?.ownerByTurnId[turn.id] ?? turn.threadId,
    }));
    const owners = new Map<string, InheritedOwnerInfo>();
    for (const owner of read.inherited.owners) owners.set(owner.threadId, owner);
    pagedOwners = owners;
  } else if (prefixLocked && read.turns.length > 0) {
    // Preserve settled live turns that aged out of a newer windowed snapshot so no hole opens
    // between the locked pagedPrefix and the new live window.
    const oldestSnapshotPosition = read.turns.reduce(
      (min, turn) => (turn.position > 0 && turn.position < min ? turn.position : min),
      Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(oldestSnapshotPosition)) {
      const nextTurnIds = new Set(serverTurns.map((turn) => turn.id));
      const existingPrefixIds = new Set(synced.pagedPrefix.map((entry) => entry.turn.id));
      const agedOut = synced.serverTurns
        .filter(
          (turn) =>
            turn.position > 0 &&
            turn.position < oldestSnapshotPosition &&
            !nextTurnIds.has(turn.id) &&
            !existingPrefixIds.has(turn.id) &&
            !isOptimisticTurnId(turn.id) &&
            !synced.tombstones.has(turn.id) &&
            !turn.forgottenBy,
        )
        .map((turn) => ({ turn, ownerThreadId: turn.threadId }));
      if (agedOut.length > 0) {
        pagedPrefix = [...synced.pagedPrefix, ...agedOut];
      }
    }
  }
  if (read.inherited?.owners.length && pagedOwners.size === 0) {
    const owners = new Map<string, InheritedOwnerInfo>();
    for (const owner of read.inherited.owners) owners.set(owner.threadId, owner);
    pagedOwners = owners;
  }

  return {
    ...synced,
    serverTurns,
    tombstones: awaitingAdmission ? synced.tombstones : applied.tombstones,
    dividers: applied.dividers,
    forgotten: applied.forgotten,
    floor: nextSeq,
    replayGapThrough: null,
    durableCursor,
    runState: reduceRunState(synced.runState, { type: "history", runState: read.runState }),
    asks: receiveAsks(synced.asks, read.asks),
    threadUsage: read.threadUsage ?? synced.threadUsage,
    older,
    pagedPrefix,
    pagedOwners,
  };
}

export function setOlderStatus(synced: SyncedThread, status: OlderTurnsStatus): SyncedThread {
  if (synced.older.status === status) return synced;
  return { ...synced, older: { ...synced.older, status } };
}

export function prependOlderTurns(synced: SyncedThread, page: OlderHistoryPage): SyncedThread {
  let pagedPrefix = synced.pagedPrefix;
  if (page.entries.length > 0) {
    const existingIds = new Set(synced.pagedPrefix.map((entry) => entry.turn.id));
    const added = page.entries.filter((entry) => !existingIds.has(entry.turn.id));
    if (added.length > 0) pagedPrefix = [...added, ...synced.pagedPrefix];
  }

  let pagedOwners = synced.pagedOwners;
  if (page.owners.length > 0) {
    const nextOwners = new Map(synced.pagedOwners);
    let changed = false;
    for (const owner of page.owners) {
      if (!nextOwners.has(owner.threadId)) {
        nextOwners.set(owner.threadId, owner);
        changed = true;
      }
    }
    if (changed) pagedOwners = nextOwners;
  }

  const older: OlderTurnsState =
    page.hasMore && page.nextCursor
      ? { status: "more", cursor: page.nextCursor }
      : EMPTY_OLDER_TURNS;

  return {
    ...synced,
    pagedPrefix,
    pagedOwners,
    older,
  };
}

export function missing(synced: SyncedThread): boolean {
  return (
    dividersAwaitingAnchorIn({ turns: synced.serverTurns, dividers: synced.dividers }).length > 0
  );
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
  if (synced.optimisticTurns.some((entry) => entry.turn.id === turn.id)) return synced;
  return { ...synced, optimisticTurns: [...synced.optimisticTurns, { turn }] };
}

export function appendLocalEditTurn(
  synced: SyncedThread,
  targetTurnId: string,
  turn: Turn,
): SyncedThread {
  if (synced.optimisticTurns.some((entry) => entry.turn.id === turn.id)) return synced;
  return {
    ...synced,
    optimisticTurns: [...synced.optimisticTurns, { turn, editOfTurnId: targetTurnId }],
  };
}

export function applyBranchTrim(
  synced: SyncedThread,
  branchParentTurnId: string | null,
  seq: string,
): SyncedThread {
  // Ignore branch trim when an already-applied snapshot covers this seq.
  if (synced.floor !== null && parseSeq(seq) !== null && compareSeq(seq, synced.floor) < 0) {
    return synced;
  }
  const serverTurns = trimTurnsAfterParent(synced.serverTurns, branchParentTurnId);
  let pagedPrefix = synced.pagedPrefix;
  let older = synced.older;
  if (synced.pagedPrefix.length > 0) {
    if (branchParentTurnId === null) {
      pagedPrefix = [];
      older = EMPTY_OLDER_TURNS;
    } else if (!synced.serverTurns.some((turn) => turn.id === branchParentTurnId)) {
      const prefixIndex = synced.pagedPrefix.findIndex(
        (entry) => entry.turn.id === branchParentTurnId,
      );
      if (prefixIndex >= 0) {
        pagedPrefix = synced.pagedPrefix.slice(0, prefixIndex + 1);
      } else {
        pagedPrefix = [];
        older = EMPTY_OLDER_TURNS;
      }
    }
  }
  if (
    serverTurns === synced.serverTurns &&
    pagedPrefix === synced.pagedPrefix &&
    older === synced.older &&
    synced.dividers.size === 0 &&
    synced.forgotten.size === 0
  ) {
    return synced;
  }
  return {
    ...synced,
    serverTurns,
    pagedPrefix,
    older,
    dividers: synced.dividers.size === 0 ? synced.dividers : new Map(),
    forgotten: synced.forgotten.size === 0 ? synced.forgotten : new Map(),
  };
}

export function receiveTurn(synced: SyncedThread, turn: Turn): SyncedThread {
  if (synced.tombstones.has(turn.id)) return synced;
  const index = synced.serverTurns.findIndex((existing) => existing.id === turn.id);
  if (index < 0) return { ...synced, serverTurns: [...synced.serverTurns, turn] };
  const serverTurns = synced.serverTurns.slice();
  serverTurns[index] = turn;
  return { ...synced, serverTurns };
}

export function receiveUsage(synced: SyncedThread, usage: UsageEventValue): SyncedThread {
  const { response, threadUsage } = usage;
  if (!response) return { ...synced, threadUsage };
  const index = synced.serverTurns.findIndex((turn) => turn.id === response.turnId);
  if (index < 0) return { ...synced, threadUsage };
  const turn = synced.serverTurns[index];
  if (!turn) return { ...synced, threadUsage };
  const existing = turn.responses.findIndex((entry) => entry.id === response.id);
  const responses =
    existing >= 0
      ? turn.responses.map((entry, at) => (at === existing ? response : entry))
      : [...turn.responses, response].sort((a, b) => a.sequence - b.sequence);
  const serverTurns = synced.serverTurns.slice();
  serverTurns[index] = {
    ...turn,
    responses,
    responseCount: responses.length,
    model: response.model,
  };
  return { ...synced, serverTurns, threadUsage };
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
  const entryIndex = raised.optimisticTurns.findIndex(
    (candidate) => candidate.turn.id === optimisticTurnId,
  );
  if (entryIndex < 0) return raised;
  const entry = raised.optimisticTurns[entryIndex];
  if (entry?.turn.role !== "user") return raised;

  const nextOptimistic = raised.optimisticTurns
    .filter((_, index) => index !== entryIndex)
    .map((candidate) =>
      candidate.turn.prevTurnId === optimisticTurnId
        ? { ...candidate, turn: { ...candidate.turn, prevTurnId: serverTurnId } }
        : candidate,
    );

  const handedBack = raised.tombstones.has(serverTurnId);
  const hasServerTurn = handedBack || raised.serverTurns.some((turn) => turn.id === serverTurnId);
  let nextServerTurns = raised.serverTurns;
  let nextPagedPrefix = raised.pagedPrefix;
  if (!hasServerTurn) {
    const serverTargetIndex = entry.editOfTurnId
      ? nextServerTurns.findIndex((turn) => turn.id === entry.editOfTurnId)
      : -1;
    const prefixTargetIndex =
      serverTargetIndex < 0 && entry.editOfTurnId
        ? nextPagedPrefix.findIndex((candidate) => candidate.turn.id === entry.editOfTurnId)
        : -1;
    let baseTurn = entry.turn;
    if (serverTargetIndex >= 0) {
      baseTurn = editOverlay(nextServerTurns, serverTargetIndex, entry.turn);
    } else if (prefixTargetIndex >= 0) {
      const prefixTurns = nextPagedPrefix.map((candidate) => candidate.turn);
      baseTurn = editOverlay(prefixTurns, prefixTargetIndex, entry.turn);
    }
    const promoted: Turn = {
      ...baseTurn,
      id: serverTurnId,
      status: "complete",
      completedAt: baseTurn.completedAt ?? completedAt,
      blocks: baseTurn.blocks.map((block) => ({ ...block, turnId: serverTurnId })),
      siblingIds: baseTurn.siblingIds.map((id) => (id === optimisticTurnId ? serverTurnId : id)),
    };
    if (serverTargetIndex >= 0) {
      nextServerTurns = [...nextServerTurns.slice(0, serverTargetIndex), promoted];
    } else if (prefixTargetIndex >= 0) {
      nextPagedPrefix = nextPagedPrefix.slice(0, prefixTargetIndex);
      nextServerTurns = [promoted];
    } else {
      nextServerTurns = [...nextServerTurns, promoted];
    }
  }

  return {
    ...raised,
    serverTurns: nextServerTurns,
    pagedPrefix: nextPagedPrefix,
    optimisticTurns: nextOptimistic,
  };
}

export function removeLocalUserTurn(synced: SyncedThread, turnId: string): SyncedThread {
  const optimisticTurns = synced.optimisticTurns.filter((entry) => entry.turn.id !== turnId);
  if (optimisticTurns.length === synced.optimisticTurns.length) return synced;
  return { ...synced, optimisticTurns };
}

export function patchOptimisticTurnStatus(
  synced: SyncedThread,
  turnId: string,
  status: TurnStatus,
  patch?: TurnStatusPatch,
): SyncedThread {
  const index = synced.optimisticTurns.findIndex((entry) => entry.turn.id === turnId);
  if (index < 0) return synced;
  const entry = synced.optimisticTurns[index];
  if (!entry) return synced;
  const patched = patchTurnStatusIn([entry.turn], turnId, status, patch);
  if (!patched?.[0]) return synced;
  const optimisticTurns = synced.optimisticTurns.map((candidate, candidateIndex) =>
    candidateIndex === index ? { ...candidate, turn: patched[0] } : candidate,
  );
  return { ...synced, optimisticTurns };
}

export function patchTurnStatus(
  synced: SyncedThread,
  turnId: string,
  status: TurnStatus,
  patch?: TurnStatusPatch,
): SyncedThread {
  const serverTurns = patchTurnStatusIn(synced.serverTurns, turnId, status, patch);
  return serverTurns ? { ...synced, serverTurns } : synced;
}

export function removeTurns(
  synced: SyncedThread,
  ids: readonly string[],
  seq: string,
): SyncedThread {
  const next = removeTurnsIn(
    { turns: synced.serverTurns, tombstones: synced.tombstones },
    ids,
    seq,
  );
  if (next.turns === synced.serverTurns && next.tombstones === synced.tombstones) return synced;
  return { ...synced, serverTurns: next.turns, tombstones: next.tombstones };
}

export function markForgotten(
  synced: SyncedThread,
  ids: readonly string[],
  byTurnId: string,
  seq = "0",
): SyncedThread {
  const next = markForgottenIn(
    { turns: synced.serverTurns, forgotten: synced.forgotten },
    ids,
    byTurnId,
    seq,
  );
  if (next.turns === synced.serverTurns && next.forgotten === synced.forgotten) return synced;
  return { ...synced, serverTurns: next.turns, forgotten: next.forgotten };
}

export function pruneStreamingTail(synced: SyncedThread): SyncedThread {
  const serverTurns = synced.serverTurns.filter(
    (turn) => !(turn.role === "assistant" && turn.status === "streaming"),
  );
  return serverTurns.length === synced.serverTurns.length ? synced : { ...synced, serverTurns };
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
};

export function syncedTurnStore(options: SyncedTurnStoreOptions): TurnStore {
  const { cell, now } = options;
  const read = (threadId: string) => cell.get(threadId) ?? EMPTY_SYNCED_THREAD;
  const write = (threadId: string, next: SyncedThread) => {
    if (next !== read(threadId)) cell.set(threadId, next);
  };
  return {
    turns: (threadId) => cell.get(threadId)?.serverTurns,

    ensureAssistantTurn(threadId: string, turnId: string, opts?: EnsureAssistantTurnOptions) {
      const synced = read(threadId);
      const result = ensureAssistantTurnIn(synced.serverTurns, threadId, turnId, now(), opts);
      if (result.kind === "rejected") return;
      if (result.turns !== synced.serverTurns) {
        write(threadId, { ...synced, serverTurns: result.turns });
      }
      options.onTurnEnsured?.(threadId, turnId);
    },

    ensureDividerTurn(threadId: string, turn: Turn, seq: string) {
      const synced = read(threadId);
      const held = { turns: synced.serverTurns, dividers: synced.dividers };
      const next = ensureDividerTurnIn(held, turn, seq);
      if (next === held) return;
      write(threadId, { ...synced, serverTurns: next.turns, dividers: next.dividers });
    },

    upsertAssistantBlock(threadId: string, turnId: string, block: Block) {
      const synced = read(threadId);
      const serverTurns = upsertBlockIn(synced.serverTurns, turnId, block);
      if (serverTurns) write(threadId, { ...synced, serverTurns });
    },

    patchTurnStatus(threadId, turnId, status, patch) {
      const synced = read(threadId);
      const before = synced.serverTurns.find((turn) => turn.id === turnId);
      if (!before) return;
      write(threadId, patchTurnStatus(synced, turnId, status, patch));
      options.onStatusPatched?.(threadId, turnId, status, before);
    },

    removeTurns(threadId, ids, seq) {
      write(threadId, removeTurns(read(threadId), ids, seq));
    },

    markForgotten(threadId, ids, byTurnId, seq) {
      write(threadId, markForgotten(read(threadId), ids, byTurnId, seq));
    },

    branchTo(threadId, branchParentTurnId, seq) {
      write(threadId, applyBranchTrim(read(threadId), branchParentTurnId, seq));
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
