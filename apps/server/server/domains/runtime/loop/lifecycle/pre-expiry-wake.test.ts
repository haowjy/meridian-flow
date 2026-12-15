import type { ThreadId } from "@meridian/contracts/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPreExpiryWakeScheduler,
  DEFAULT_PRE_EXPIRY_WAKE_POLICY,
  type PreExpiryWakeScheduler,
  resolvePreExpiryDelayMs,
  resolvePreExpiryWakePolicy,
} from "./pre-expiry-wake.js";

const THREAD_1 = "thread-1" as ThreadId;
const THREAD_2 = "thread-2" as ThreadId;

describe("resolvePreExpiryDelayMs", () => {
  it("subtracts safety margin and caps 5m KV cache at capMs (4m)", () => {
    expect(resolvePreExpiryDelayMs(300)).toBe(4 * 60_000);
  });

  it("subtracts safety margin when below cap", () => {
    expect(resolvePreExpiryDelayMs(180)).toBe(150_000);
  });

  it("caps 1h+ KV cache at capMs (4m)", () => {
    expect(resolvePreExpiryDelayMs(3600)).toBe(4 * 60_000);
    expect(resolvePreExpiryDelayMs(7200)).toBe(4 * 60_000);
  });

  it("floors very short KV cache TTLs at minMs (30s)", () => {
    expect(resolvePreExpiryDelayMs(45)).toBe(30_000);
    expect(resolvePreExpiryDelayMs(10)).toBe(30_000);
  });

  it("uses fallbackMs (2m) when promptCache TTL is missing or invalid", () => {
    expect(resolvePreExpiryDelayMs(null)).toBe(2 * 60_000);
    expect(resolvePreExpiryDelayMs(undefined)).toBe(2 * 60_000);
    expect(resolvePreExpiryDelayMs(0)).toBe(2 * 60_000);
    expect(resolvePreExpiryDelayMs(-5)).toBe(2 * 60_000);
    expect(resolvePreExpiryDelayMs(Number.NaN)).toBe(2 * 60_000);
  });

  it("honors policy overrides", () => {
    const custom = resolvePreExpiryWakePolicy({
      safetyMarginMs: 15_000,
      capMs: 5 * 60_000,
      minMs: 10_000,
      fallbackMs: 90_000,
    });
    expect(custom.capMs).toBe(5 * 60_000);
    expect(DEFAULT_PRE_EXPIRY_WAKE_POLICY.capMs).toBe(4 * 60_000);
    expect(resolvePreExpiryDelayMs(300, custom)).toBe(285_000);
    expect(resolvePreExpiryDelayMs(null, custom)).toBe(90_000);
    expect(resolvePreExpiryDelayMs(20, custom)).toBe(10_000);
  });
});

describe("PreExpiryWakeScheduler", () => {
  const schedulers: PreExpiryWakeScheduler[] = [];

  afterEach(() => {
    vi.useRealTimers();
    for (const scheduler of schedulers.splice(0)) {
      scheduler.close();
    }
  });

  it("coalesces multiple contributors into one <system_update> on a single per-thread timer", async () => {
    vi.useFakeTimers();
    const wakes: { threadId: ThreadId; text: string; idempotencyKey: string; source: string }[] =
      [];
    const scheduler = createPreExpiryWakeScheduler({
      policy: { minMs: 1_000, capMs: 60_000, safetyMarginMs: 1_000, fallbackMs: 2_000 },
      resolveKvCacheTtlSeconds: async () => 5, // 5s - 1s = 4s
      enqueueSystemUpdate: async (input) => {
        wakes.push(input);
      },
    });
    schedulers.push(scheduler);

    let tasksActive = true;
    let keepWarmActive = true;

    scheduler.register({
      name: "sandbox_tasks",
      hasWork: (id) => id === THREAD_1 && tasksActive,
      collectUpdate: () => {
        tasksActive = false;
        return "Task bg_1 is still running.";
      },
    });
    scheduler.register({
      name: "keepwarm",
      hasWork: (id) => id === THREAD_1 && keepWarmActive,
      collectUpdate: () => {
        keepWarmActive = false;
        return "Cache keepwarm ping.";
      },
    });

    // Multiple sync() calls arm only one timer.
    scheduler.sync(THREAD_1);
    scheduler.sync(THREAD_1);

    await vi.advanceTimersByTimeAsync(3_999);
    expect(wakes).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.threadId).toBe(THREAD_1);
    expect(wakes[0]?.source).toBe("pre_expiry_wake");
    expect(wakes[0]?.text).toBe(
      "<system_update>\nTask bg_1 is still running.\n\nCache keepwarm ping.\n</system_update>",
    );

    // Neither contributor has work left, so no further wakes fire.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(wakes).toHaveLength(1);
  });

  it("skips firing when the thread is running and re-arms without calling contributors", async () => {
    vi.useFakeTimers();
    let running = true;
    let remaining = 2;
    const wakes: string[] = [];
    const collectSpy = vi.fn(() => {
      remaining -= 1;
      return `check-in ${2 - remaining}`;
    });

    const scheduler = createPreExpiryWakeScheduler({
      policy: { minMs: 1_000, fallbackMs: 1_000 },
      isThreadRunning: async () => running,
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    schedulers.push(scheduler);

    scheduler.register({
      name: "test",
      hasWork: (id) => id === THREAD_1 && remaining > 0,
      collectUpdate: collectSpy,
    });
    scheduler.sync(THREAD_1);

    await vi.advanceTimersByTimeAsync(2_500);
    expect(wakes).toHaveLength(0);
    expect(collectSpy).not.toHaveBeenCalled();

    running = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wakes).toHaveLength(2);
    expect(collectSpy).toHaveBeenCalledTimes(2);
  });

  it("resets the timer on reset() and cancels when work disappears or unregistered", async () => {
    vi.useFakeTimers();
    const wakes: string[] = [];
    const scheduler = createPreExpiryWakeScheduler({
      policy: { minMs: 1_000, fallbackMs: 2_000 },
      enqueueSystemUpdate: async ({ text }) => {
        wakes.push(text);
      },
    });
    schedulers.push(scheduler);

    const active = new Set<ThreadId>([THREAD_1, THREAD_2]);
    const unregister = scheduler.register({
      name: "test",
      hasWork: (id) => active.has(id),
      collectUpdate: (id) => `ping ${id}`,
    });
    scheduler.sync(THREAD_1);
    scheduler.sync(THREAD_2);

    // After 1.5s, reset THREAD_1 — it should now fire at t=3.5s, while THREAD_2 fires at t=2s.
    await vi.advanceTimersByTimeAsync(1_500);
    scheduler.reset(THREAD_1);

    await vi.advanceTimersByTimeAsync(500);
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toContain(THREAD_2);

    // Unregistering cancels THREAD_1 before its reset deadline arrives.
    unregister();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(wakes).toHaveLength(1);
  });
});
