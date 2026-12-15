import { describe, expect, it } from "vitest";
import { DEFAULT_SANDBOX_TASK_POLICY, resolveSandboxTaskPolicy } from "./task-policy.js";

describe("resolveSandboxTaskPolicy", () => {
  it("returns defaults when no overrides are given", () => {
    expect(resolveSandboxTaskPolicy()).toBe(DEFAULT_SANDBOX_TASK_POLICY);
  });

  it("merges partial overrides onto defaults", () => {
    const custom = resolveSandboxTaskPolicy({
      detachAfterMs: 5_000,
      maxCheckInsPerTask: 3,
    });
    expect(custom.detachAfterMs).toBe(5_000);
    expect(custom.maxCheckInsPerTask).toBe(3);
    expect(custom.maxSyncWaitMs).toBe(DEFAULT_SANDBOX_TASK_POLICY.maxSyncWaitMs);
    expect(custom.maxTaskRuntimeMs).toBe(DEFAULT_SANDBOX_TASK_POLICY.maxTaskRuntimeMs);
  });
});
