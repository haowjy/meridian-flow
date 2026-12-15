import type { ThreadId } from "@meridian/contracts/runtime";
import { describe, expect, it, vi } from "vitest";
import { createInMemoryEventSink } from "../../../observability/index.js";
import { sweepWakes } from "./sweep-wakes.js";
import { createWakeIfRunnable } from "./wake-if-runnable.js";

describe("wakeIfRunnable", () => {
  it("does not start if shutdown begins while the queue is read", async () => {
    const shutdown = { started: false };
    const selectPending = async () => {
      shutdown.started = true;
      return [{ intent: "message" }] as Awaited<
        ReturnType<Parameters<typeof createWakeIfRunnable>[0]["delivery"]["selectPending"]>
      >;
    };
    const start = vi.fn();
    const wake = createWakeIfRunnable({
      shutdown,
      delivery: { selectPending },
      runStarter: { start },
    });
    await wake("thread" as ThreadId);
    expect(start).not.toHaveBeenCalled();
  });
});

const THREAD_A = "thread-a" as ThreadId;

const THREAD_B = "thread-b" as ThreadId;

describe("sweepWakes", () => {
  it("pages past poisoned candidates and wraps to retry them", async () => {
    const delivery = {
      pendingMessageThreads: async (limit: number, after?: ThreadId) =>
        [THREAD_A, THREAD_B].filter((id) => !after || id > after).slice(0, limit),
    };
    const authority = { readMany: async () => new Map() };
    const started: ThreadId[] = [];
    let afterThreadId: ThreadId | undefined;
    for (let i = 0; i < 3; i++) {
      ({ cursor: afterThreadId } = await sweepWakes({
        eventSink: createInMemoryEventSink(),
        delivery,
        authority,
        limit: 1,
        afterThreadId,
        runStarter: {
          async start(id) {
            started.push(id);
            if (id === THREAD_A) throw new Error("exhausted balance");
          },
        },
      }));
    }
    expect(started).toEqual([THREAD_A, THREAD_B, THREAD_A]);
  });
});
