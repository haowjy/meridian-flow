import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { withObservabilityChild } from "./__tests__/observability-child.js";

describe("process shutdown hooks", () => {
  it("starts every drain on SIGTERM before a hung callback reaches the process deadline", async () => {
    await withObservabilityChild("deadline", 100, async ({ child, exited, tracePath }) => {
      const signalledAt = Date.now();
      child.kill("SIGTERM");
      expect(await exited).toEqual([0, null]);
      expect(Date.now() - signalledAt).toBeGreaterThanOrEqual(75);
      expect(new Set((await readFile(tracePath, "utf8")).trim().split("\n"))).toEqual(
        new Set(["runtime-drain-start", "rooms-drain-start"]),
      );
    });
  });

  it("forces exit on a second signal while a drain is still running", async () => {
    await withObservabilityChild(
      "deadline",
      60_000,
      async ({ child, exited, tracePath, waitFor }) => {
        child.kill("SIGTERM");
        await waitFor("draining\n");
        child.kill("SIGINT");
        expect(await exited).toEqual([1, null]);
        expect(await readFile(tracePath, "utf8")).not.toContain("flush");
      },
    );
  });
});
