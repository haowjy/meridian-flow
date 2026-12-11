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
  threadUsage: ThreadUsage | null;
  older: OlderTurnsState;
  pagedPrefix: readonly PagedTurnEntry[];
  pagedOwners: ReadonlyMap<string, InheritedOwnerInfo>;
};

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
  threadUsage: null,
  older: EMPTY_OLDER_TURNS,
  pagedPrefix: [],
  pagedOwners: EMPTY_OWNERS,
};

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
  const turns = reconcileSnapshotTurns(synced.turns, applied.turns, {
    runningTurnId: read.runningTurnId,
  });
  const awaitingAdmission = synced.turns.some((turn) => isOptimisticTurnId(turn.id));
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
      const nextTurnIds = new Set(turns.map((turn) => turn.id));
      const existingPrefixIds = new Set(synced.pagedPrefix.map((entry) => entry.turn.id));
      const agedOut = synced.turns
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
    turns,
    tombstones: awaitingAdmission ? synced.tombstones : applied.tombstones,
    dividers: applied.dividers,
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
  return dividersAwaitingAnchorIn(synced).length > 0;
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

export function receiveTurn(synced: SyncedThread, turn: Turn): SyncedThread {
  if (synced.tombstones.has(turn.id)) return synced;
  const index = synced.turns.findIndex((existing) => existing.id === turn.id);
  if (index < 0) return { ...synced, turns: [...synced.turns, turn] };
  const turns = synced.turns.slice();
  turns[index] = turn;
  return { ...synced, turns };
}

export function receiveUsage(synced: SyncedThread, usage: UsageEventValue): SyncedThread {
  const { response, threadUsage } = usage;
  if (!response) return { ...synced, threadUsage };
  const index = synced.turns.findIndex((turn) => turn.id === response.turnId);
  if (index < 0) return { ...synced, threadUsage };
  const turn = synced.turns[index];
  const existing = turn.responses.findIndex((entry) => entry.id === response.id);
  const responses =
    existing >= 0
      ? turn.responses.map((entry, at) => (at === existing ? response : entry))
      : [...turn.responses, response].sort((a, b) => a.sequence - b.sequence);
  const turns = synced.turns.slice();
  turns[index] = {
    ...turn,
    responses,
    responseCount: responses.length,
    model: response.model,
  };
  return { ...synced, turns, threadUsage };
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
