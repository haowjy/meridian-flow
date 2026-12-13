import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { useCommittedThreadDatabase } from "../test-support/drizzle-reset.js";
import { withObservabilityChild } from "./__tests__/observability-child.js";

useCommittedThreadDatabase();

it("drains a paid runtime turn once on SIGTERM and flushes before exit", async () => {
  await withObservabilityChild("signal", null, async ({ child, exited, tracePath }) => {
    child.kill("SIGTERM");
    expect(await exited).toEqual([0, null]);
    const trace = (await readFile(tracePath, "utf8")).trim().split("\n");
    expect(trace.filter((event) => event === "settle-paid-response:1")).toHaveLength(1);
    expect(trace).toContain("reply-error-shutdown:shutdown:This response failed.");
    expect(trace).toContain("acknowledge-adopted-message:true");
    expect(trace.at(-1)).toBe("flush");
  });
});
