import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";

const CALLER = "caller" as ThreadId;
const SIBLING = "sibling" as ThreadId;
const CHILD = "child" as ThreadId;
const STRANGER = "stranger" as ThreadId;

function thread(input: {
  id: string;
  parentThreadId?: string | null;
  rootThreadId?: string;
  projectId?: string;
  userId?: string;
  kind?: "primary" | "subagent";
  ref?: string | null;
}): Thread {
  return {
    id: input.id,
    projectId: input.projectId ?? "project-1",
    userId: input.userId ?? "user-1",
    kind: input.kind ?? "subagent",
    ref: input.ref ?? null,
    parentThreadId: input.parentThreadId ?? null,
    rootThreadId: input.rootThreadId ?? input.id,
  } as unknown as Thread;
}

function repo(threads: Thread[]) {
  const byId = new Map(threads.map((entry) => [entry.id, entry]));
  return {
    async findReadableByRef(reader: { projectId: string }, ref: string) {
      return (
        threads.find((entry) => entry.projectId === reader.projectId && entry.ref === ref) ?? null
      );
    },
    async findById(id: ThreadId) {
      return byId.get(id) ?? null;
    },
  };
}

async function authorize(input: { caller: Thread; targetRef: string; threads: Thread[] }) {
  const { authorizeThreadMessage } = await import("./authorize-thread-message.js");
  return authorizeThreadMessage({
    callerThread: input.caller,
    targetRef: input.targetRef,
    threads: repo(input.threads) as never,
  });
}

describe("authorizeThreadMessage", () => {
  it.each([false, true])(
    "admits a direct handoff message outside the subtree (reverse=%s)",
    async (reverse) => {
      const source = thread({ id: CALLER, ref: "c1", kind: "primary" });
      const handoff = {
        ...thread({ id: "handoff", ref: "c2", kind: "primary" }),
        originType: "handoff",
        originTurnId: "cutoff",
      } as Thread;
      const outcome = await authorize({
        caller: reverse ? source : handoff,
        targetRef: reverse ? "c2" : "c1",
        threads: [source, handoff],
      });
      expect(outcome).toMatchObject({ ok: true, inSubtree: false });
    },
  );

  it("marks a descendant in the subtree and a lineage sibling outside it", async () => {
    const caller = thread({ id: CALLER, rootThreadId: CALLER, kind: "primary", ref: "c1" });
    const sibling = thread({ id: SIBLING, rootThreadId: CALLER, ref: "p1" });
    const child = thread({ id: CHILD, parentThreadId: CALLER, rootThreadId: CALLER, ref: "p2" });
    const threads = [caller, sibling, child];

    expect(await authorize({ caller, targetRef: "p1", threads })).toMatchObject({
      ok: true,
      target: { id: SIBLING },
      inSubtree: false,
    });
    expect(await authorize({ caller, targetRef: "p2", threads })).toMatchObject({
      ok: true,
      target: { id: CHILD },
      inSubtree: true,
    });
  });

  it("admits a different lineage in the same project", async () => {
    const caller = thread({ id: CALLER, rootThreadId: CALLER, kind: "primary", ref: "c1" });
    const stranger = thread({ id: STRANGER, rootThreadId: STRANGER, ref: "p9" });
    expect(await authorize({ caller, targetRef: "p9", threads: [caller, stranger] })).toMatchObject(
      { ok: true, target: { id: STRANGER }, inSubtree: false },
    );
  });

  it("keeps an ancestor outside the subtree (no wait cycle)", async () => {
    const caller = thread({ id: CALLER, parentThreadId: SIBLING, rootThreadId: SIBLING });
    const ancestor = thread({ id: SIBLING, rootThreadId: SIBLING, kind: "primary", ref: "c1" });
    expect(await authorize({ caller, targetRef: "c1", threads: [ancestor] })).toMatchObject({
      ok: true,
      inSubtree: false,
    });
  });

  it("keeps a fork and its source outside each other's subtree", async () => {
    const source = thread({ id: CALLER, rootThreadId: CALLER, kind: "primary", ref: "c1" });
    const fork = thread({ id: SIBLING, rootThreadId: CALLER, kind: "primary", ref: "c2" });
    const threads = [source, fork];
    expect(await authorize({ caller: source, targetRef: "c2", threads })).toMatchObject({
      ok: true,
      target: { id: SIBLING },
      inSubtree: false,
    });
    expect(await authorize({ caller: fork, targetRef: "c1", threads })).toMatchObject({
      ok: true,
      target: { id: CALLER },
      inSubtree: false,
    });
  });

  it("returns not-found for a malformed or unknown ref", async () => {
    const caller = thread({ id: CALLER, rootThreadId: CALLER, kind: "primary" });
    const malformed = await authorize({ caller, targetRef: "nope", threads: [caller] });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.error.code).toBe("thread_message_target_not_found");

    const unknown = await authorize({ caller, targetRef: "p4", threads: [caller] });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe("thread_message_target_not_found");
  });
});
