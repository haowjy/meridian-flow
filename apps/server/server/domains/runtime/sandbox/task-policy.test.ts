import { describe, expect, it } from "vitest";
import {
  DEFAULT_SANDBOX_TASK_POLICY,
  resolveCheckInDelayMs,
  resolveSandboxTaskPolicy,
} from "./task-policy.js";

describe("resolveCheckInDelayMs", () => {
  it("subtracts safety margin and caps 5m KV cache at checkInCapMs (4m)", () => {
    // 5m = 300s -> 300s - 30s = 270s -> capped at 240s (4m)
    expect(resolveCheckInDelayMs(300)).toBe(4 * 60_000);
  });

  it("subtracts safety margin when below cap", () => {
    // 3m = 180s -> 180s - 30s = 150s
    expect(resolveCheckInDelayMs(180)).toBe(150_000);
  });

  it("caps 1h+ KV cache at checkInCapMs (4m)", () => {
    expect(resolveCheckInDelayMs(3600)).toBe(4 * 60_000);
    expect(resolveCheckInDelayMs(7200)).toBe(4 * 60_000);
  });

  it("floors very short KV cache TTLs at checkInMinMs (30s)", () => {
    expect(resolveCheckInDelayMs(45)).toBe(30_000);
    expect(resolveCheckInDelayMs(10)).toBe(30_000);
  });

  it("uses checkInFallbackMs (2m) when promptCache TTL is missing or invalid", () => {
    expect(resolveCheckInDelayMs(null)).toBe(2 * 60_000);
    expect(resolveCheckInDelayMs(undefined)).toBe(2 * 60_000);
    expect(resolveCheckInDelayMs(0)).toBe(2 * 60_000);
    expect(resolveCheckInDelayMs(-5)).toBe(2 * 60_000);
    expect(resolveCheckInDelayMs(Number.NaN)).toBe(2 * 60_000);
  });

  it("honors policy overrides", () => {
    const custom = resolveSandboxTaskPolicy({
      checkInSafetyMarginMs: 15_000,
      checkInCapMs: 5 * 60_000,
      checkInMinMs: 10_000,
      checkInFallbackMs: 90_000,
    });
    expect(custom.detachAfterMs).toBe(DEFAULT_SANDBOX_TASK_POLICY.detachAfterMs);
    expect(resolveCheckInDelayMs(300, custom)).toBe(285_000);
    expect(resolveCheckInDelayMs(null, custom)).toBe(90_000);
    expect(resolveCheckInDelayMs(20, custom)).toBe(10_000);
  });
});
