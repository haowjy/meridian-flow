import type { ThreadId, UserId } from "@meridian/contracts";
import type { Sandbox, SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSandboxHost } from "./sandbox-host.js";
import { createSandboxUsageMeter, type SandboxCreditDebitInput } from "./usage-meter.js";

const WRITER_A = "writer-a" as UserId;
const CHAT_1 = "chat-1" as ThreadId;
const CHAT_2 = "chat-2" as ThreadId;

function testSpecForWriter(writerId: UserId): SandboxSpec {
  return {
    name: `test-${writerId}`,
    labels: { app: "meridian-flow", writerId },
    image: "meridian-writer-distro:local",
    cpu: 2,
    memoryMiB: 2048,
    network: { kind: "hosts", hosts: ["*"] },
    mounts: [],
    workdir: "/workspaces",
    lifetimeSeconds: 3600,
  };
}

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

  it("debits accrued active time on inUse -> 0 with UUID window usageEventId", async () => {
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

    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({
      userId: WRITER_A,
      sandbox: true,
      millicredits: "450",
    });
    expect(debits[0]?.usageEventId).toMatch(/^sandbox:writer-a:[0-9a-f-]+:0$/);
  });

  it("assigns distinct usageEventIds to two windows starting in the same millisecond", async () => {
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
    nowMs += 1_000;
    meter.onActiveChange(WRITER_A, false);

    // Second window starts at the exact same timestamp as the first window ended (or even same ms).
    nowMs = 1_000_000;
    meter.onActiveChange(WRITER_A, true);
    nowMs += 1_000;
    meter.onActiveChange(WRITER_A, false);
    await meter.close();

    expect(debits).toHaveLength(2);
    expect(debits[0]?.usageEventId).not.toBe(debits[1]?.usageEventId);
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

    expect(debits).toHaveLength(3);
    expect(debits.map((d) => d.millicredits)).toEqual(["600", "600", "60"]);
    const prefix = debits[0]?.usageEventId.replace(/:0$/, "");
    expect(debits.map((d) => d.usageEventId)).toEqual([
      `${prefix}:0`,
      `${prefix}:1`,
      `${prefix}:2`,
    ]);
  });

  it("does not double-bill concurrent leases, runs onSandboxReady once, and destroys on host close", async () => {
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
    const onSandboxReady = vi.fn(async () => {});
    const host = createSandboxHost({
      backend,
      specForWriter: testSpecForWriter,
      onSandboxReady,
      idleMs: 10,
      onActiveChange: (writerId, active) => meter.onActiveChange(writerId, active),
    });

    const [lease1, lease2] = await Promise.all([
      host.openChat(WRITER_A, CHAT_1),
      host.openChat(WRITER_A, CHAT_2),
    ]);
    expect(onSandboxReady).toHaveBeenCalledOnce();
    expect(lease1.activeChatIds()).toEqual(new Set([CHAT_1, CHAT_2]));

    nowMs += 30_000;
    await lease1.release();
    // Still active via lease2 — should NOT have flushed yet.
    expect(debits).toHaveLength(0);

    nowMs += 10_000;
    await lease2.release();
    await host.close();
    await meter.close();

    // Total elapsed across overlapping leases = 40s * 5 = 200 mc (billed once, not twice).
    expect(debits).toHaveLength(1);
    expect(debits[0]).toMatchObject({
      userId: WRITER_A,
      sandbox: true,
      millicredits: "200",
    });
    // Backends own disk persistence; SandboxHost calls destroy() on close/idle to free memory.
    expect(getDestroyCalls()).toBe(1);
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
