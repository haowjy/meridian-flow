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
  trimTurnsAfterParent,
  upsertBlockIn,
} from "../turns/turn-ops";
import { isOptimisticTurnId } from "../view/optimistic-turn-id";

export type OptimisticTurnEntry = {
  turn: Turn;
  editOfTurnId?: string;
};

export type SyncedThread = {
  unavailable: FailureOccurrence | null;
  serverTurns: Turn[];
  optimisticTurns: readonly OptimisticTurnEntry[];
  turns: Turn[];
  tombstones: Tombstones;
  dividers: HeldDividers;
  forgotten: ForgottenStamps;
  floor: string | null;
  durableCursor: string | null;
  deliveryCursor: string | null;
  eventsApplied: number;
  runState: RunStateSlice;
  asks: ChatAsks;
};

export const EMPTY_SYNCED_THREAD: SyncedThread = {
  unavailable: null,
  serverTurns: [],
  optimisticTurns: [],
  turns: [],
  tombstones: new Map(),
  dividers: new Map(),
  forgotten: new Map(),
  floor: null,
  durableCursor: null,
  deliveryCursor: null,
  eventsApplied: 0,
  runState: INITIAL_RUN_STATE_SLICE,
  asks: EMPTY_CHAT_ASKS,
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
    if (editOfTurnId) {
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

export function findTurn(synced: SyncedThread, turnId: string): Turn | undefined {
  return (
    synced.serverTurns.find((turn) => turn.id === turnId) ??
    synced.optimisticTurns.find((entry) => entry.turn.id === turnId)?.turn
  );
}

export function findServerTurn(synced: SyncedThread, turnId: string): Turn | undefined {
  return synced.serverTurns.find((turn) => turn.id === turnId);
}

export type ReadFacts = {
  turns: Turn[];
  asks: readonly ThreadAsk[];
  nextSeq: string;
  runningTurnId: string | null;
  runState: RunState;
};

export function acceptsSnapshot(synced: SyncedThread, nextSeq: string): boolean {
  if (parseSeq(nextSeq) === null) return false;
  return synced.floor === null || compareSeq(nextSeq, synced.floor) >= 0;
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
  const turns = projectVisibleTurns(serverTurns, synced.optimisticTurns);
  return {
    ...synced,
    serverTurns,
    turns,
    tombstones: awaitingAdmission ? synced.tombstones : applied.tombstones,
    dividers: applied.dividers,
    forgotten: applied.forgotten,
    floor: nextSeq,
    durableCursor,
    runState: reduceRunState(synced.runState, { type: "history", runState: read.runState }),
    asks: receiveAsks(synced.asks, read.asks),
  };
}

export function missing(synced: SyncedThread): boolean {
  if (dividersAwaitingAnchorIn({ turns: synced.serverTurns, dividers: synced.dividers }).length > 0)
    return true;
  const { record } = synced.runState.view;
  if (!record) return false;
  const held = new Set(synced.serverTurns.map((turn) => turn.id));
  return unheldWriterMessages(record, (id) => held.has(id)).length > 0;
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
  const optimisticTurns = [...synced.optimisticTurns, { turn }];
  return {
    ...synced,
    optimisticTurns,
    turns: projectVisibleTurns(synced.serverTurns, optimisticTurns),
  };
}

export function appendLocalEditTurn(
  synced: SyncedThread,
  targetTurnId: string,
  turn: Turn,
): SyncedThread {
  if (synced.optimisticTurns.some((entry) => entry.turn.id === turn.id)) return synced;
  const targetIndex = synced.turns.findIndex((candidate) => candidate.id === targetTurnId);
  const editedTurn = targetIndex >= 0 ? editOverlay(synced.turns, targetIndex, turn) : turn;
  const optimisticTurns = [
    ...synced.optimisticTurns,
    { turn: editedTurn, editOfTurnId: targetTurnId },
  ];
  return {
    ...synced,
    optimisticTurns,
    turns: projectVisibleTurns(synced.serverTurns, optimisticTurns),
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
  if (
    serverTurns === synced.serverTurns &&
    synced.dividers.size === 0 &&
    synced.forgotten.size === 0
  ) {
    return synced;
  }
  return {
    ...synced,
    serverTurns,
    turns: projectVisibleTurns(serverTurns, synced.optimisticTurns),
    dividers: synced.dividers.size === 0 ? synced.dividers : new Map(),
    forgotten: synced.forgotten.size === 0 ? synced.forgotten : new Map(),
  };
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

  const projectedTurn =
    projectVisibleTurns(raised.serverTurns, raised.optimisticTurns.slice(0, entryIndex + 1)).find(
      (candidate) => candidate.id === optimisticTurnId,
    ) ?? entry.turn;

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
  if (!hasServerTurn) {
    const promoted: Turn = {
      ...projectedTurn,
      id: serverTurnId,
      status: "complete",
      completedAt: projectedTurn.completedAt ?? completedAt,
      blocks: projectedTurn.blocks.map((block) => ({ ...block, turnId: serverTurnId })),
      siblingIds: projectedTurn.siblingIds.map((id) =>
        id === optimisticTurnId ? serverTurnId : id,
      ),
    };
    const targetIndex = entry.editOfTurnId
      ? nextServerTurns.findIndex((turn) => turn.id === entry.editOfTurnId)
      : -1;
    nextServerTurns =
      targetIndex >= 0
        ? [...nextServerTurns.slice(0, targetIndex), promoted]
        : [...nextServerTurns, promoted];
  }

  return {
    ...raised,
    serverTurns: nextServerTurns,
    optimisticTurns: nextOptimistic,
    turns: projectVisibleTurns(nextServerTurns, nextOptimistic),
  };
}

export function removeLocalUserTurn(synced: SyncedThread, turnId: string): SyncedThread {
  const optimisticTurns = synced.optimisticTurns.filter((entry) => entry.turn.id !== turnId);
  if (optimisticTurns.length === synced.optimisticTurns.length) return synced;
  return {
    ...synced,
    optimisticTurns,
    turns: projectVisibleTurns(synced.serverTurns, optimisticTurns),
  };
}

export function patchTurnStatus(
  synced: SyncedThread,
  turnId: string,
  status: TurnStatus,
  patch?: TurnStatusPatch,
): SyncedThread {
  if (isOptimisticTurnId(turnId)) {
    const index = synced.optimisticTurns.findIndex((entry) => entry.turn.id === turnId);
    if (index < 0) return synced;
    const entry = synced.optimisticTurns[index];
    if (!entry) return synced;
    const patched = patchTurnStatusIn([entry.turn], turnId, status, patch);
    if (!patched?.[0]) return synced;
    const optimisticTurns = synced.optimisticTurns.map((candidate, candidateIndex) =>
      candidateIndex === index ? { ...candidate, turn: patched[0] } : candidate,
    );
    return {
      ...synced,
      optimisticTurns,
      turns: projectVisibleTurns(synced.serverTurns, optimisticTurns),
    };
  }
  const serverTurns = patchTurnStatusIn(synced.serverTurns, turnId, status, patch);
  return serverTurns
    ? {
        ...synced,
        serverTurns,
        turns: projectVisibleTurns(serverTurns, synced.optimisticTurns),
      }
    : synced;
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
  return {
    ...synced,
    serverTurns: next.turns,
    turns: projectVisibleTurns(next.turns, synced.optimisticTurns),
    tombstones: next.tombstones,
  };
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
  return {
    ...synced,
    serverTurns: next.turns,
    turns: projectVisibleTurns(next.turns, synced.optimisticTurns),
    forgotten: next.forgotten,
  };
}

export function pruneStreamingTail(synced: SyncedThread): SyncedThread {
  const serverTurns = synced.serverTurns.filter(
    (turn) => !(turn.role === "assistant" && turn.status === "streaming"),
  );
  return serverTurns.length === synced.serverTurns.length
    ? synced
    : {
        ...synced,
        serverTurns,
        turns: projectVisibleTurns(serverTurns, synced.optimisticTurns),
      };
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
        write(threadId, {
          ...synced,
          serverTurns: result.turns,
          turns: projectVisibleTurns(result.turns, synced.optimisticTurns),
        });
      }
      options.onTurnEnsured?.(threadId, turnId);
    },

    ensureDividerTurn(threadId: string, turn: Turn, seq: string) {
      const synced = read(threadId);
      const held = { turns: synced.serverTurns, dividers: synced.dividers };
      const next = ensureDividerTurnIn(held, turn, seq);
      if (next === held) return;
      write(threadId, {
        ...synced,
        serverTurns: next.turns,
        turns: projectVisibleTurns(next.turns, synced.optimisticTurns),
        dividers: next.dividers,
      });
    },

    upsertAssistantBlock(threadId: string, turnId: string, block: Block) {
      const synced = read(threadId);
      const serverTurns = upsertBlockIn(synced.serverTurns, turnId, block);
      if (serverTurns) {
        write(threadId, {
          ...synced,
          serverTurns,
          turns: projectVisibleTurns(serverTurns, synced.optimisticTurns),
        });
      }
    },

    patchTurnStatus(threadId, turnId, status, patch) {
      const synced = read(threadId);
      const before = findTurn(synced, turnId);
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
