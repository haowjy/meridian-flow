import type { ThreadId, UserId } from "@meridian/contracts";
import type { SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";
import { createFakeSandboxBackend } from "@meridian-flow/runtime/sandbox/testing";
import { describe, expect, it } from "vitest";
import { createSandboxHost } from "./sandbox-host.js";

const WRITER_A = "writer-a" as UserId;
const CHAT_1 = "chat-1" as ThreadId;

function testSpecForWriter(writerId: UserId): SandboxSpec {
  return {
    name: `test-${writerId}`,
    image: "ghcr.io/haowjy/meridian-writer-distro:2",
    cpu: 2,
    memoryMiB: 2048,
    network: { kind: "internet" },
    workdir: "/workspaces",
  };
}

describe("SandboxHost", () => {
  it("reaps unheld orphan sandboxes on startup without touching sandboxes held by the host", async () => {
    const fake = createFakeSandboxBackend();
    const orphan1 = await fake.create(testSpecForWriter("orphan-1" as UserId));
    const orphan2 = await fake.create(testSpecForWriter("orphan-2" as UserId));

    let releaseList!: () => void;
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });

    const backend: SandboxBackend = {
      create: (spec, signal) => fake.create(spec, signal),
      async *list(signal) {
        await listGate;
        yield* fake.list(signal);
      },
    };

    let reapOutcome: { deleted: number; failed: number; error?: unknown } | null = null;
    let resolveReap!: () => void;
    const reapDone = new Promise<void>((resolve) => {
      resolveReap = resolve;
    });

    const host = createSandboxHost({
      backend,
      specForWriter: testSpecForWriter,
      reapOnStartup: true,
      onReapComplete: (result) => {
        reapOutcome = result;
        resolveReap();
      },
    });

    // Open a chat before startup listing completes; the reaper must not destroy the held sandbox.
    const lease = await host.openChat(WRITER_A, CHAT_1);
    releaseList();
    await reapDone;

    expect(await orphan1.exitCode()).not.toBeNull();
    expect(await orphan2.exitCode()).not.toBeNull();
    expect(await lease.sandbox.exitCode()).toBeNull();
    expect(reapOutcome).toEqual({ deleted: 2, failed: 0 });

    await lease.release();
    await host.close();
  });
});
