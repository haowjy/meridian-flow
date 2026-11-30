import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { withObservabilityChild } from "./__tests__/observability-child.js";

describe("process shutdown hooks", () => {
  it("starts every drain on SIGTERM before a hung callback reaches the process deadline", async () => {
    const stderr = await withObservabilityChild(
      "deadline",
      100,
      async ({ child, exited, tracePath }) => {
        const signalledAt = Date.now();
        child.kill("SIGTERM");
        expect(await exited).toEqual([1, null]);
        expect(Date.now() - signalledAt).toBeGreaterThanOrEqual(75);
        expect(new Set((await readFile(tracePath, "utf8")).trim().split("\n"))).toEqual(
          new Set(["runtime-drain-start", "rooms-drain-start"]),
        );
      },
    );
    expect(stderr).toContain("Server shutdown deadline expired after 100 ms");
  });

  it("forces exit on a second signal while a drain is still running", async () => {
    const stderr = await withObservabilityChild(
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
    expect(stderr).toContain("Server shutdown interrupted by a second signal");
  });
});
