import type { ThreadId, UserId } from "@meridian/contracts";
import type { SandboxBackend, SandboxSpec } from "@meridian-flow/runtime/sandbox";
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
    mounts: [],
    workdir: "/workspaces",
  };
}

describe("SandboxHost", () => {
  it("reaps unheld orphan sandboxes on startup without touching sandboxes held by the host", async () => {
    const destroyedIds: string[] = [];
    let releaseList!: () => void;
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });

    const backend: SandboxBackend = {
      async create() {
        return {
          id: "held-1",
          async exitCode() {
            return null;
          },
          async destroy() {
            destroyedIds.push("held-1");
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
      },
      async *list() {
        await listGate;
        for (const id of ["orphan-1", "held-1", "orphan-2"]) {
          yield {
            id,
            async exitCode() {
              return null;
            },
            async destroy() {
              destroyedIds.push(id);
            },
          };
        }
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

    expect(destroyedIds).toEqual(["orphan-1", "orphan-2"]);
    expect(reapOutcome).toEqual({ deleted: 2, failed: 0 });

    await lease.release();
    await host.close();
  });
});
