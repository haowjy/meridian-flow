import type { AGUIEvent, Turn } from "@meridian/contracts/protocol";
import { EventType } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { EMPTY_SYNCED_THREAD, type SyncedThread, syncedTurnStore } from "../sync/synced-thread";
import {
  TURN_FIXTURE_EVENTS,
  TURN_FIXTURE_NOW,
  TURN_FIXTURE_REWRITE_EVENT,
  TURN_FIXTURE_THREAD_ID,
} from "../test-support/turn-events";
import { createTurnReducer } from "./reduce-turn-event";
import { applySnapshotTo } from "./turn-ops";

const THREAD = TURN_FIXTURE_THREAD_ID;

function instance(now = () => TURN_FIXTURE_NOW) {
  let synced: SyncedThread = EMPTY_SYNCED_THREAD;
  const base = syncedTurnStore({
    cell: { get: () => synced, set: (_id, next) => (synced = next) },
    now,
  });
  const store = {
    ...base,
    hydrate(_threadId: string, turns: readonly Turn[], nextSeq: string): boolean {
      if (synced.floor !== null && BigInt(nextSeq) < BigInt(synced.floor)) return false;
      const applied = applySnapshotTo(synced, turns, nextSeq);
      synced = { ...synced, ...applied, serverTurns: applied.turns, floor: nextSeq };
      return true;
    },
  };
  return { store, reducer: createTurnReducer({ store, now }) };
}
type TestStore = ReturnType<typeof instance>["store"];

describe("turn reducer", () => {
  it("keeps typed results and ordering across a complete fixture stream", () => {
    const whole = instance();
    const statuses: unknown[] = [];
    for (const event of TURN_FIXTURE_EVENTS) {
      whole.reducer.applyEvent(THREAD, event);
      statuses.push(whole.store.turns(THREAD)?.[0]?.status);
    }
    const turns = whole.store.turns(THREAD) ?? [];
    expect(turns.map((turn) => [turn.id, turn.status])).toEqual([
      ["turn-1", "complete"],
      ["turn-2", "error"],
    ]);
    const [turn] = turns;
    expect(turn?.blocks.map((block) => [block.sequence, block.id])).toEqual([
      [0, "m1"],
      [1, "turn-1::1"],
      [2, "tool-call-1"],
      [3, "m2"],
      [4, expect.stringMatching(/^text_[1-9]\d*$/)],
      [7, "late-b"],
      [9, "late-c"],
    ]);
    expect(turn?.blocks.find((block) => block.blockType === "tool_use")?.content).toMatchObject({
      result: { schema: "meridian.agent-edit.v1", status: "success" },
    });
    expect(turn?.createdAt).toBe(TURN_FIXTURE_NOW);
    expect(turn?.completedAt).toBe(TURN_FIXTURE_NOW);
    expect(turn?.blocks.every((block) => block.createdAt === TURN_FIXTURE_NOW)).toBe(true);
    const before = whole.store.turns(THREAD);
    whole.reducer.applyEvent(THREAD, TURN_FIXTURE_REWRITE_EVENT);
    expect(whole.store.turns(THREAD)).toBe(before);
  });

  describe("a handed-back message leaving the conversation", () => {
    const user = (id: string) => ({ id, role: "user", blocks: [] }) as unknown as Turn;
    const handedBack = (...ids: string[]) =>
      ({
        type: EventType.CUSTOM,
        name: "meridian.messages.handed_back",
        value: { userTurnIds: ids },
      }) as unknown as AGUIEvent;
    const ids = (store: TestStore) => store.turns(THREAD)?.map((turn) => turn.id);

    it("stays gone against a snapshot read before the removal, until a snapshot covers it", () => {
      const { store, reducer } = instance();
      store.hydrate(THREAD, [user("m1"), user("m2")], "5000");
      reducer.applyEvent(THREAD, handedBack("m2"), "7000");
      expect(ids(store)).toEqual(["m1"]);
      store.hydrate(THREAD, [user("m1"), user("m2")], "6000");
      expect(ids(store)).toEqual(["m1"]);
      store.hydrate(THREAD, [user("m1")], "7001");
      store.hydrate(THREAD, [user("m1"), user("m2")], "8000");
      expect(ids(store)).toEqual(["m1", "m2"]);
    });

    it("is a no-op when the hand-back answer removed the turns before the frame", () => {
      const { store, reducer } = instance();
      store.hydrate(THREAD, [user("m1"), user("m2")], "5000");
      store.removeTurns(THREAD, ["m2", "gone-already"], "7999");
      const before = store.turns(THREAD);
      reducer.applyEvent(THREAD, handedBack("m2"), "7000");
      expect(store.turns(THREAD)).toBe(before);
      store.hydrate(THREAD, [user("m1"), user("m2")], "7500");
      expect(ids(store)).toEqual(["m1"]);
    });
  });
  it("stamps forgotten turns whether or not they are held yet, and no older snapshot clears the stamp", () => {
    const { store, reducer } = instance();
    const forgotten = (...turnIds: string[]) =>
      ({
        type: EventType.CUSTOM,
        name: "meridian.turns.forgotten",
        value: { turnIds, byTurnId: "next", reason: "forgotten" },
      }) as unknown as AGUIEvent;
    const turn = (id: string) =>
      ({ id, role: "user", blocks: [], forgottenBy: null }) as unknown as Turn;
    const stamps = () => store.turns(THREAD)?.map((held) => [held.id, held.forgottenBy]);
    store.hydrate(THREAD, [turn("u1"), turn("f1")], "5000");
    reducer.applyEvent(THREAD, forgotten("f1", "u0"), "7000");
    expect(stamps()).toEqual([
      ["u1", null],
      ["f1", "next"],
    ]);
    store.hydrate(THREAD, [turn("u0"), turn("u1"), turn("f1")], "6000");
    expect(stamps()).toEqual([
      ["u0", "next"],
      ["u1", null],
      ["f1", "next"],
    ]);
    reducer.applyEvent(
      THREAD,
      {
        type: EventType.CUSTOM,
        name: "meridian.turns.forgotten",
        value: { turnIds: ["f1"], byTurnId: "later", reason: "forgotten" },
      } as unknown as AGUIEvent,
      "7100",
    );
    expect(stamps()?.[2]).toEqual(["f1", "next"]);
  });
});
