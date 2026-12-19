import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts";
import type { BashResult } from "@meridian/contracts/threads";
import type { ExecChunk, Sandbox } from "@meridian-flow/runtime/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPreExpiryWakeScheduler,
  type PreExpiryWakeScheduler,
} from "../loop/lifecycle/pre-expiry-wake.js";
import type { ChatLease } from "./sandbox-host.js";
import { createSandboxTaskManager, type SandboxTaskManager } from "./task-manager.js";

const WRITER_A = "user-a" as UserId;
const WRITER_B = "user-b" as UserId;
const THREAD_1 = "thread-1" as ThreadId;
const THREAD_2 = "thread-2" as ThreadId;
const TURN_1 = "turn-1" as TurnId;

interface DeferredExec {
  push(chunk: ExecChunk): void;
  finish(code: number): void;
  aborted: boolean;
  sandbox: Sandbox;
}

function createControllableExec(): DeferredExec {
  const queue: (ExecChunk | null)[] = [];
  let notify: (() => void) | null = null;
  let done = false;
  const state: DeferredExec = {
    aborted: false,
    push(chunk) {
      if (done) return;
      queue.push(chunk);
      notify?.();
      notify = null;
    },
    finish(code) {
      if (done) return;
      done = true;
      queue.push({ type: "exit", code });
      queue.push(null);
      notify?.();
      notify = null;
    },
    sandbox: {
      id: "sb-test",
      exec(_input: unknown, signal?: AbortSignal) {
        return {
          async *[Symbol.asyncIterator]() {
            const onAbort = () => {
              state.aborted = true;
              if (!done) {
                done = true;
                queue.push(null);
                notify?.();
                notify = null;
              }
            };
            if (signal?.aborted) {
              onAbort();
              return;
            }
            signal?.addEventListener("abort", onAbort, { once: true });
            try {
              while (true) {
                while (queue.length > 0) {
                  const next = queue.shift();
                  if (next === null) return;
                  if (next) yield next;
                }
                if (done) return;
                await new Promise<void>((resolve) => {
                  notify = resolve;
                });
              }
            } finally {
              signal?.removeEventListener("abort", onAbort);
            }
          },
        };
      },
      readFile: vi.fn(),
      writeFile: vi.fn(),
      exitCode: vi.fn(async () => null),
      destroy: vi.fn(async () => {}),
    } as unknown as Sandbox,
  };
  return state;
}

function createFakeLease(sandbox: Sandbox): {
  lease: ChatLease;
  release: ReturnType<typeof vi.fn>;
} {
  const release = vi.fn(async () => {});
  const lease: ChatLease = {
    sandbox,
    cwd: "/workspaces/t1/space",
    workspaceSandboxPath: "/workspaces/t1/space",
    resolveExecPath: (path) => path,
    activeChatIds: () => new Set(["t1"]),
    invalidate: async () => {},
    release,
  };
  return { lease, release };
}

describe("SandboxTaskManager", () => {
  const managers: SandboxTaskManager[] = [];
  const schedulers: PreExpiryWakeScheduler[] = [];

  afterEach(async () => {
    vi.useRealTimers();
    for (const scheduler of schedulers.splice(0)) {
      scheduler.close();
    }
    for (const manager of managers.splice(0)) {
      await manager.close();
    }
  });

  it("keeps fast commands synchronous with no task metadata, block updates, or wakes", async () => {
    const blockUpdates: BashResult[] = [];
    const wakes: string[] = [];
    const manager = createSandboxTaskManager({
      policy: { detachAfterMs: 1_000 },
      updateToolResultBlock: async ({ result }) => {
        blockUpdates.push(result);
      },
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    managers.push(manager);

    const exec = createControllableExec();
    const { lease, release } = createFakeLease(exec.sandbox);
    const startPromise = manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-1",
      command: "echo hi",
      execCommand: "echo hi",
      lease,
      syncOut: async () => ({ files: [{ change: "created", path: "notes.md" }] }),
    });

    exec.push({ type: "stdout", data: "hi\n" });
    exec.finish(0);

    const res = await startPromise;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.detached).toBe(false);
    expect(res.output.task).toBeUndefined();
    expect(res.output.stdout).toBe("hi\n");
    expect(res.output.files).toEqual([{ change: "created", path: "notes.md" }]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(blockUpdates).toHaveLength(0);
    expect(wakes).toHaveLength(0);
  });

  it("auto-detaches slow commands, streams output, syncs on completion, and fires completion wake", async () => {
    vi.useFakeTimers();
    const blockUpdates: { result: BashResult; terminal: boolean }[] = [];
    const wakes: { text: string; idempotencyKey: string }[] = [];
    const manager = createSandboxTaskManager({
      policy: {
        detachAfterMs: 1_000,
        streamFlushIntervalMs: 200,
      },
      updateToolResultBlock: async ({ result, terminal }) => {
        blockUpdates.push({ result, terminal });
      },
      enqueueSystemUpdate: async ({ text, idempotencyKey }) => {
        wakes.push({ text, idempotencyKey });
      },
    });
    managers.push(manager);

    const exec = createControllableExec();
    const { lease, release } = createFakeLease(exec.sandbox);
    const syncOut = vi.fn(async () => ({
      files: [{ change: "created" as const, path: "book.epub" }],
    }));

    const startPromise = manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-slow",
      command: "pandoc -o book.epub",
      execCommand: "pandoc -o book.epub",
      lease,
      syncOut,
    });

    exec.push({ type: "stdout", data: "step 1\n" });
    await vi.advanceTimersByTimeAsync(1_000);

    const started = await startPromise;
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.detached).toBe(true);
    expect(started.output.task?.status).toBe("running");
    expect(started.output.task?.monitor).toBe(true);
    expect(release).not.toHaveBeenCalled();

    // Stream live output while detached -> throttled block.updated fires.
    exec.push({ type: "stdout", data: "step 2\n" });
    await vi.advanceTimersByTimeAsync(200);
    expect(blockUpdates.some((u) => !u.terminal && u.result.stdout.includes("step 2"))).toBe(true);

    // Finish command -> syncOut runs, final block.updated emitted, lease released, completion wake fired.
    exec.finish(0);
    await vi.advanceTimersByTimeAsync(10);

    expect(syncOut).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    const terminalUpdate = blockUpdates.at(-1);
    expect(terminalUpdate?.terminal).toBe(true);
    expect(terminalUpdate?.result.task?.status).toBe("completed");
    expect(terminalUpdate?.result.files).toEqual([{ change: "created", path: "book.epub" }]);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.text).toContain("book.epub");
    expect(wakes[0]?.text).toContain('status "completed"');
  });

  it("suppresses check-ins and completion wakes when monitor is false or unmonitored, while still enforcing maxTaskRuntimeMs", async () => {
    vi.useFakeTimers();
    const wakes: string[] = [];
    const preExpiryWake = createPreExpiryWakeScheduler({
      policy: { minMs: 1_000, fallbackMs: 2_000 },
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    schedulers.push(preExpiryWake);
    const manager = createSandboxTaskManager({
      policy: {
        maxTaskRuntimeMs: 5_000,
      },
      preExpiryWake,
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    managers.push(manager);

    const exec = createControllableExec();
    const { lease, release } = createFakeLease(exec.sandbox);
    const started = await manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-server",
      command: "python3 -m http.server",
      execCommand: "python3 -m http.server",
      lease,
      syncOut: async () => ({ files: [] }),
      background: true,
      monitor: false,
    });

    expect(started.ok && started.detached).toBe(true);
    if (!started.ok || !started.output.task) return;
    const taskId = started.output.task.id;

    // Advance past check-in interval -> no wakes.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(wakes).toHaveLength(0);
    expect(manager.status(taskId, { writerId: WRITER_A, threadId: THREAD_1 })?.status).toBe(
      "running",
    );

    // Advance past maxTaskRuntimeMs -> killed cleanly, still no wakes because unmonitored.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(exec.aborted).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(manager.status(taskId, { writerId: WRITER_A, threadId: THREAD_1 })?.status).toBe(
      "timed_out",
    );
    expect(wakes).toHaveLength(0);
  });

  it("stops a running task cleanly via stop() and enforces writer/thread authorization", async () => {
    const wakes: string[] = [];
    const manager = createSandboxTaskManager({
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    managers.push(manager);

    const exec = createControllableExec();
    const { lease, release } = createFakeLease(exec.sandbox);
    const started = await manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-stop",
      command: "sleep 60",
      execCommand: "sleep 60",
      lease,
      syncOut: async () => ({ files: [] }),
      background: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok || !started.output.task) return;
    const taskId = started.output.task.id;

    // Wrong writer / wrong thread cannot inspect or stop.
    expect(manager.status(taskId, { writerId: WRITER_B, threadId: THREAD_1 })).toBeNull();
    expect(manager.status(taskId, { writerId: WRITER_A, threadId: THREAD_2 })).toBeNull();
    expect(await manager.stop(taskId, { writerId: WRITER_B, threadId: THREAD_1 })).toBeNull();

    const stopped = await manager.stop(taskId, { writerId: WRITER_A, threadId: THREAD_1 });
    expect(stopped?.status).toBe("stopped");
    expect(exec.aborted).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    expect(wakes).toHaveLength(0);
  });

  it("coalesces check-ins via PreExpiryWakeScheduler, skips when running, and stops after maxCheckInsPerTask", async () => {
    vi.useFakeTimers();
    let threadBusy = true;
    const wakes: string[] = [];
    const preExpiryWake = createPreExpiryWakeScheduler({
      policy: { minMs: 1_000, fallbackMs: 1_000 },
      isThreadRunning: async () => threadBusy,
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    schedulers.push(preExpiryWake);
    const manager = createSandboxTaskManager({
      policy: {
        maxCheckInsPerTask: 2,
        maxTaskRuntimeMs: 60_000,
      },
      preExpiryWake,
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    managers.push(manager);

    const exec1 = createControllableExec();
    const exec2 = createControllableExec();
    const { lease: lease1 } = createFakeLease(exec1.sandbox);
    const { lease: lease2 } = createFakeLease(exec2.sandbox);
    const started1 = await manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-checkin-1",
      command: "long-job-1",
      execCommand: "long-job-1",
      lease: lease1,
      syncOut: async () => ({ files: [] }),
      background: true,
    });
    const started2 = await manager.start({
      writerId: WRITER_A,
      projectId: "project-1" as ProjectId,
      threadId: THREAD_1,
      turnId: TURN_1,
      toolCallId: "tc-checkin-2",
      command: "long-job-2",
      execCommand: "long-job-2",
      lease: lease2,
      syncOut: async () => ({ files: [] }),
      background: true,
    });
    expect(started1.ok && started2.ok).toBe(true);

    // While thread is busy, pre-expiry timer fires but skips waking and does not burn budget.
    await vi.advanceTimersByTimeAsync(2_500);
    expect(wakes).toHaveLength(0);

    // Once idle, both tasks coalesce into one <system_update> per wake tick, up to maxCheckInsPerTask (2).
    threadBusy = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wakes).toHaveLength(2);
    expect(wakes[0]).toContain("long-job-1");
    expect(wakes[0]).toContain("long-job-2");
    expect(wakes[0]).toContain("bash_task");
  });

  it("serializes per-chat sync operations via withChatSyncLock", async () => {
    const manager = createSandboxTaskManager();
    managers.push(manager);

    const order: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const p1 = manager.withChatSyncLock(THREAD_1, async () => {
      order.push("start-1");
      await firstGate;
      order.push("end-1");
    });
    const p2 = manager.withChatSyncLock(THREAD_1, async () => {
      order.push("start-2");
      order.push("end-2");
    });

    await Promise.resolve();
    expect(order).toEqual(["start-1"]);
    releaseFirst();
    await Promise.all([p1, p2]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
  });
});
