import type { ThreadId } from "@meridian/contracts/runtime";
import { describe, expect, it, vi } from "vitest";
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
    const wake = vi.fn();
    const wakeIfRunnable = createWakeIfRunnable({
      shutdown,
      delivery: { selectPending },
      inboxWaker: { wake },
    });
    await wakeIfRunnable("thread" as ThreadId);
    expect(wake).not.toHaveBeenCalled();
  });
});

const THREAD_A = "thread-a" as ThreadId;

const THREAD_B = "thread-b" as ThreadId;

describe("sweepWakes", () => {
  it("pages through candidates and wraps to the start", async () => {
    const delivery = {
      pendingMessageThreads: async (limit: number, after?: ThreadId) =>
        [THREAD_A, THREAD_B].filter((id) => !after || id > after).slice(0, limit),
    };
    const authority = { readMany: async () => new Map() };
    const started: ThreadId[] = [];
    let afterThreadId: ThreadId | undefined;
    for (let i = 0; i < 3; i++) {
      ({ cursor: afterThreadId } = await sweepWakes({
        delivery,
        authority,
        limit: 1,
        afterThreadId,
        inboxWaker: {
          async wake(id) {
            started.push(id);
          },
        },
      }));
    }
    expect(started).toEqual([THREAD_A, THREAD_B, THREAD_A]);
  });
});
