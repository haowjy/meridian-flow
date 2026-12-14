import type { Block, JsonValue, Turn } from "@meridian/contracts/protocol";
import type { RunState } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import {
  acceptDurableBlockSeq,
  acceptsSnapshot,
  acknowledgeAdmission,
  appendLocalEditTurn,
  appendLocalUserTurn,
  applyRead,
  EMPTY_SYNCED_THREAD,
  findServerTurn,
  patchOptimisticTurnStatus,
  prependOlderTurns,
  projectVisibleTurns,
  removeLocalUserTurn,
  removeTurns,
  type SyncedThread,
  syncedTurnStore,
  visibleTurns,
} from "./synced-thread";

const IDLE = {
  version: "0",
  items: [],
  sentThrough: 0,
  execution: null,
  mode: "direct",
  blocked: null,
} as RunState;

function customBlock(props: Record<string, JsonValue>): Block {
  return {
    id: "card-1",
    turnId: "turn-1",
    responseId: null,
    blockType: "custom",
    sequence: 4,
    content: { kind: "helper-result", props },
    status: "complete",
    textContent: null,
    createdAt: "2026-09-23T00:00:00.000Z",
  };
}

function cellOver(initial: SyncedThread = EMPTY_SYNCED_THREAD) {
  let value: SyncedThread | undefined = initial;
  return {
    cell: { get: () => value, set: (_threadId: string, next: SyncedThread) => (value = next) },
    value: () => value as SyncedThread,
  };
}

const localRow = {
  id: "turn_local_1",
  role: "user",
  status: "pending",
  blocks: [],
} as never as Turn;

describe("durable block wire freshness", () => {
  it("keeps the cursor and snapshot floor monotonic beyond safe integers", () => {
    let synced = EMPTY_SYNCED_THREAD;
    const accept = (seq: string) => {
      const next = acceptDurableBlockSeq(synced, seq);
      if (next) synced = next;
      return next !== null;
    };
    const seq = "9007199254740993000";
    expect(accept(seq)).toBe(true);
    expect(accept(seq)).toBe(false);
    expect(accept("9007199254740992999")).toBe(false);
    expect(accept("invalid")).toBe(false);
    expect(acceptsSnapshot(synced, seq)).toBe(false);
    expect(acceptsSnapshot(synced, "9007199254740993001")).toBe(true);
  });

  it("does not let a stale read alter the turns", () => {
    const { cell, value } = cellOver();
    const store = syncedTurnStore({ cell, now: () => "2026-09-23T00:00:00.000Z" });
    store.ensureAssistantTurn("thread-1", "turn-1");
    store.upsertAssistantBlock("thread-1", "turn-1", customBlock({ outcome: "done" }));
    const before = store.turns("thread-1");
    cell.set("thread-1", acceptDurableBlockSeq(value(), "375000") as SyncedThread);
    expect(
      applyRead(value(), {
        turns: [],
        asks: [],
        nextSeq: "375000",
        runningTurnId: null,
        runState: IDLE,
      }),
    ).toBeNull();
    expect(store.turns("thread-1")).toBe(before);
    expect(value().durableCursor).toBe("375000");
  });
});

it("drops an optimistic row whose admission answer names a message another tab handed back", () => {
  const when = "2026-09-23T00:00:00.000Z";
  let synced = appendLocalUserTurn(EMPTY_SYNCED_THREAD, localRow);
  synced = removeTurns(synced, ["turn-server-1"], "7000");
  synced = acknowledgeAdmission(synced, localRow.id, "turn-server-1", "6001", when);
  expect(visibleTurns(synced)).toEqual([]);
  const stale = applyRead(synced, {
    turns: [{ id: "turn-server-1", role: "user", blocks: [] } as never],
    asks: [],
    nextSeq: "6500",
    runningTurnId: null,
    runState: IDLE,
  });
  expect(stale ? visibleTurns(stale) : undefined).toEqual([]);

  let waiting = appendLocalUserTurn(EMPTY_SYNCED_THREAD, localRow);
  waiting = removeTurns(waiting, ["turn-server-2"], "7000");
  waiting = applyRead(waiting, {
    turns: [],
    asks: [],
    nextSeq: "8000",
    runningTurnId: null,
    runState: IDLE,
  }) as SyncedThread;
  expect(visibleTurns(waiting).map((turn) => turn.id)).toEqual([localRow.id]);
  waiting = acknowledgeAdmission(waiting, localRow.id, "turn-server-2", "6001", when);
  expect(visibleTurns(waiting)).toEqual([]);
});

function serverTurn(id: string, role: "user" | "assistant", prevTurnId: string | null): Turn {
  return {
    id,
    role,
    status: "complete",
    prevTurnId,
    siblingIds: [id],
    blocks: [],
  } as never as Turn;
}

describe("optimistic edit projection", () => {
  it("restores the newest server tail without duplication after an intervening snapshot", () => {
    const u1 = serverTurn("u1", "user", null);
    const a1 = serverTurn("a1", "assistant", "u1");
    const u2 = serverTurn("u2", "user", "a1");
    const a2 = serverTurn("a2", "assistant", "u2");
    const u3 = serverTurn("u3", "user", "a2");
    const a3 = serverTurn("a3", "assistant", "u3");
    const opt = { ...localRow, id: "turn_local_opt1", siblingIds: [] } as never as Turn;

    let synced = applyRead(EMPTY_SYNCED_THREAD, {
      turns: [u1, a1, u2, a2],
      asks: [],
      nextSeq: "10",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;

    synced = appendLocalEditTurn(synced, "u2", opt);
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);

    synced = applyRead(synced, {
      turns: [u1, a1, u2, a2, u3, a3],
      asks: [],
      nextSeq: "20",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);

    synced = removeLocalUserTurn(synced, "turn_local_opt1");
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
      "u3",
      "a3",
    ]);
  });

  it("yields cleanly when an intervening snapshot switches to another branch", () => {
    const u1 = serverTurn("u1", "user", null);
    const a1 = serverTurn("a1", "assistant", "u1");
    const u2 = serverTurn("u2", "user", "a1");
    const a2 = serverTurn("a2", "assistant", "u2");
    const u2v2 = serverTurn("u2_v2", "user", "a1");
    const a2v2 = serverTurn("a2_v2", "assistant", "u2_v2");
    const opt = { ...localRow, id: "turn_local_opt1", siblingIds: [] } as never as Turn;

    let synced = applyRead(EMPTY_SYNCED_THREAD, {
      turns: [u1, a1, u2, a2],
      asks: [],
      nextSeq: "10",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    synced = appendLocalEditTurn(synced, "u2", opt);

    synced = applyRead(synced, {
      turns: [u1, a1, u2v2, a2v2],
      asks: [],
      nextSeq: "20",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual([
      "u1",
      "a1",
      "u2_v2",
      "a2_v2",
      "turn_local_opt1",
    ]);

    synced = removeLocalUserTurn(synced, "turn_local_opt1");
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "u2_v2", "a2_v2"]);
  });

  it("preserves an outer optimistic edit when a nested earlier optimistic edit is removed", () => {
    const u1 = serverTurn("u1", "user", null);
    const a1 = serverTurn("a1", "assistant", "u1");
    const u2 = serverTurn("u2", "user", "a1");
    const a2 = serverTurn("a2", "assistant", "u2");
    const opt1 = { ...localRow, id: "turn_local_opt1", siblingIds: [] } as never as Turn;
    const opt2 = { ...localRow, id: "turn_local_opt2", siblingIds: [] } as never as Turn;

    let synced = applyRead(EMPTY_SYNCED_THREAD, {
      turns: [u1, a1, u2, a2],
      asks: [],
      nextSeq: "10",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    synced = appendLocalEditTurn(synced, "u2", opt1);
    synced = appendLocalEditTurn(synced, "u1", opt2);
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["turn_local_opt2"]);

    synced = applyRead(synced, {
      turns: [u1, a1, u2, a2],
      asks: [],
      nextSeq: "20",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["turn_local_opt2"]);

    synced = removeLocalUserTurn(synced, "turn_local_opt2");
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);
  });

  it("stops truncating once an optimistic edit is rejected so later turns stay visible", () => {
    const u1 = serverTurn("u1", "user", null);
    const a1 = serverTurn("a1", "assistant", "u1");
    const u2 = serverTurn("u2", "user", "a1");
    const a2 = serverTurn("a2", "assistant", "u2");
    const u3 = serverTurn("u3", "user", "a2");
    const a3 = serverTurn("a3", "assistant", "u3");
    const opt = { ...localRow, id: "turn_local_opt1", siblingIds: [] } as never as Turn;

    let synced = applyRead(EMPTY_SYNCED_THREAD, {
      turns: [u1, a1, u2, a2],
      asks: [],
      nextSeq: "10",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    synced = appendLocalEditTurn(synced, "u2", opt);
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);

    synced = patchOptimisticTurnStatus(synced, "turn_local_opt1", "error");
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
      "turn_local_opt1",
    ]);

    synced = applyRead(synced, {
      turns: [u1, a1, u2, a2, u3, a3],
      asks: [],
      nextSeq: "20",
      runningTurnId: null,
      runState: IDLE,
    }) as SyncedThread;
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
      "u3",
      "a3",
      "turn_local_opt1",
    ]);

    synced = patchOptimisticTurnStatus(synced, "turn_local_opt1", "pending");
    expect(visibleTurns(synced).map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);
  });

  it("finds, projects, and promotes an inline edit targeting a turn in pagedPrefix", () => {
    const u1 = serverTurn("u1", "user", null);
    const a1 = serverTurn("a1", "assistant", "u1");
    const u2 = serverTurn("u2", "user", "a1");
    const a2 = serverTurn("a2", "assistant", "u2");
    const u3 = serverTurn("u3", "user", "a2");
    const a3 = serverTurn("a3", "assistant", "u3");
    const opt = { ...localRow, id: "turn_local_opt1", siblingIds: [] } as never as Turn;

    let synced = applyRead(EMPTY_SYNCED_THREAD, {
      turns: [u3, a3],
      asks: [],
      nextSeq: "10",
      runningTurnId: null,
      runState: IDLE,
      hasOlderTurns: true,
      olderCursor: "cursor-1",
    }) as SyncedThread;
    synced = prependOlderTurns(synced, {
      entries: [u1, a1, u2, a2].map((turn) => ({ turn, ownerThreadId: "t1" })),
      owners: [],
      hasMore: false,
      nextCursor: null,
    });

    expect(findServerTurn(synced, "u2")?.id).toBe("u2");

    synced = appendLocalEditTurn(synced, "u2", opt);
    const combinedBefore = [
      ...synced.pagedPrefix.map((entry) => entry.turn),
      ...synced.serverTurns,
    ];
    const projected = projectVisibleTurns(combinedBefore, synced.optimisticTurns);
    expect(projected.map((turn) => turn.id)).toEqual(["u1", "a1", "turn_local_opt1"]);
    expect(projected[2]?.prevTurnId).toBe("a1");
    expect(projected[2]?.siblingIds).toEqual(["u2", "turn_local_opt1"]);

    synced = acknowledgeAdmission(
      synced,
      "turn_local_opt1",
      "u2_v2",
      "20",
      "2026-01-01T00:00:00.000Z",
    );
    expect(synced.pagedPrefix.map((entry) => entry.turn.id)).toEqual(["u1", "a1"]);
    expect(synced.serverTurns.map((turn) => turn.id)).toEqual(["u2_v2"]);
    expect(synced.serverTurns[0]?.prevTurnId).toBe("a1");
    expect(synced.serverTurns[0]?.siblingIds).toEqual(["u2", "u2_v2"]);
  });
});
