import type { ThreadId, UserId } from "@meridian/contracts";
import type { Sandbox, SandboxBackend } from "@meridian-flow/runtime/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSandboxHost } from "./sandbox-host.js";
import { createSandboxUsageMeter, type SandboxCreditDebitInput } from "./usage-meter.js";

const WRITER_A = "writer-a" as UserId;
const CHAT_1 = "chat-1" as ThreadId;
const CHAT_2 = "chat-2" as ThreadId;

function makeFakeBackend() {
  let nextId = 1;
  let destroyCalls = 0;
  const backend: SandboxBackend = {
    async create(spec) {
      const id = `sbx-${nextId++}`;
      const sandbox: Sandbox = {
        id,
        labels: spec.labels,
        async exitCode() {
          return null;
        },
        async destroy() {
          destroyCalls += 1;
        },
        async *exec() {
          yield { type: "exit", code: 0 };
        },
        async writeFile() {},
        async readFile() {
          return { ok: false, reason: "missing" };
        },
        async listDirectory() {
          return { ok: true, entries: [], more: false };
        },
      };
      return sandbox;
    },
    async *list() {},
  };
  return { backend, getDestroyCalls: () => destroyCalls };
}

describe("SandboxUsageMeter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("debits accrued active time on inUse -> 0 with deterministic usageEventId", async () => {
    let nowMs = 1_000_000;
    const debits: SandboxCreditDebitInput[] = [];
    const meter = createSandboxUsageMeter({
      millicreditsPerSecond: 10,
      flushIntervalMs: 5 * 60_000,
      now: () => nowMs,
      debit: async (input) => {
        debits.push(input);
      },
    });

    meter.onActiveChange(WRITER_A, true);
    nowMs += 45_000; // 45s * 10 mc/s = 450 mc
    meter.onActiveChange(WRITER_A, false);
    await meter.close();

    expect(debits).toEqual([
      {
        userId: WRITER_A,
        sandbox: true,
        millicredits: "450",
        usageEventId: `sandbox:${WRITER_A}:1000000:0`,
      },
    ]);
  });

  it("never calls debit when millicreditsPerSecond <= 0", async () => {
    let nowMs = 1_000_000;
    const debit = vi.fn(async () => {});
    const meter = createSandboxUsageMeter({
      millicreditsPerSecond: 0,
      flushIntervalMs: 1_000,
      now: () => nowMs,
      debit,
    });

    meter.onActiveChange(WRITER_A, true);
    nowMs += 120_000;
    meter.onActiveChange(WRITER_A, false);
    await meter.close();

    expect(debit).not.toHaveBeenCalled();
  });

  it("flushes periodically every 5 minutes and flushes remainder on inUse -> 0", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(10_000_000));
    const debits: SandboxCreditDebitInput[] = [];
    const meter = createSandboxUsageMeter({
      millicreditsPerSecond: 2,
      flushIntervalMs: 5 * 60_000,
      debit: async (input) => {
        debits.push(input);
      },
    });

    meter.onActiveChange(WRITER_A, true);
    await vi.advanceTimersByTimeAsync(5 * 60_000); // 300s * 2 = 600
    await vi.advanceTimersByTimeAsync(5 * 60_000); // 300s * 2 = 600
    await vi.advanceTimersByTimeAsync(30_000); // 30s * 2 = 60
    meter.onActiveChange(WRITER_A, false);
    await meter.close();

    expect(debits).toEqual([
      {
        userId: WRITER_A,
        sandbox: true,
        millicredits: "600",
        usageEventId: `sandbox:${WRITER_A}:10000000:0`,
      },
      {
        userId: WRITER_A,
        sandbox: true,
        millicredits: "600",
        usageEventId: `sandbox:${WRITER_A}:10000000:1`,
      },
      {
        userId: WRITER_A,
        sandbox: true,
        millicredits: "60",
        usageEventId: `sandbox:${WRITER_A}:10000000:2`,
      },
    ]);
  });

  it("does not double-bill concurrent leases on the same writer and preserves persistent sandboxes", async () => {
    let nowMs = 5_000_000;
    const debits: SandboxCreditDebitInput[] = [];
    const meter = createSandboxUsageMeter({
      millicreditsPerSecond: 5,
      flushIntervalMs: 5 * 60_000,
      now: () => nowMs,
      debit: async (input) => {
        debits.push(input);
      },
    });

    const { backend, getDestroyCalls } = makeFakeBackend();
    const host = createSandboxHost({
      backend,
      persistent: true,
      idleMs: 10,
      onActiveChange: (writerId, active) => meter.onActiveChange(writerId, active),
    });

    const lease1 = await host.openChat(WRITER_A, CHAT_1);
    nowMs += 10_000;
    const lease2 = await host.openChat(WRITER_A, CHAT_2);
    nowMs += 20_000;
    await lease1.release();
    // Still active via lease2 — should NOT have flushed yet.
    expect(debits).toHaveLength(0);

    nowMs += 10_000;
    await lease2.release();
    await host.close();
    await meter.close();

    // Total elapsed across overlapping leases = 40s * 5 = 200 mc (billed once, not twice).
    expect(debits).toEqual([
      {
        userId: WRITER_A,
        sandbox: true,
        millicredits: "200",
        usageEventId: `sandbox:${WRITER_A}:5000000:0`,
      },
    ]);
    // Persistent mode never calls sandbox.destroy() on idle or host close.
    expect(getDestroyCalls()).toBe(0);
  });

  it("flushes active writers when close() is called", async () => {
    let nowMs = 2_000_000;
    const debits: SandboxCreditDebitInput[] = [];
    const meter = createSandboxUsageMeter({
      millicreditsPerSecond: 4,
      flushIntervalMs: 5 * 60_000,
      now: () => nowMs,
      debit: async (input) => {
        debits.push(input);
      },
    });

    meter.onActiveChange(WRITER_A, true);
    nowMs += 15_000;
    await meter.close();

    expect(debits).toHaveLength(1);
    expect(debits[0]?.millicredits).toBe("60");
  });
});
