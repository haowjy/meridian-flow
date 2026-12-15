export interface SandboxTaskPolicy {
  /** Auto-detach threshold for synchronous wait when no timeoutMs is given (ms). */
  readonly detachAfterMs: number;
  /** Maximum sync wait threshold a caller can request before auto-detaching (ms). */
  readonly maxSyncWaitMs: number;
  /** Wake this long before KV cache TTL expires (ms). */
  readonly checkInSafetyMarginMs: number;
  /** Cap on check-in delay even for long KV caches so hung jobs aren't ignored (ms). */
  readonly checkInCapMs: number;
  /** Floor on check-in delay so very short TTLs don't spam check-ins (ms). */
  readonly checkInMinMs: number;
  /** Fallback check-in delay when the serving model has no promptCache TTL (ms). */
  readonly checkInFallbackMs: number;
  /** Hard safety cap before killing runaway or forgotten background tasks (ms). */
  readonly maxTaskRuntimeMs: number;
  /** Maximum check-in wakes per task if the model neither stops nor unmonitors it. */
  readonly maxCheckInsPerTask: number;
  /** Throttle interval for live output updates to the originating tool_result block (ms). */
  readonly streamFlushIntervalMs: number;
  /** Maximum concurrent running background tasks per chat/thread. */
  readonly maxConcurrentTasksPerChat: number;
}

export const DEFAULT_SANDBOX_TASK_POLICY: SandboxTaskPolicy = {
  detachAfterMs: 15_000,
  maxSyncWaitMs: 60_000,
  checkInSafetyMarginMs: 30_000,
  checkInCapMs: 4 * 60_000,
  checkInMinMs: 30_000,
  checkInFallbackMs: 2 * 60_000,
  maxTaskRuntimeMs: 30 * 60_000,
  maxCheckInsPerTask: 8,
  streamFlushIntervalMs: 500,
  maxConcurrentTasksPerChat: 4,
};

export function resolveSandboxTaskPolicy(
  overrides?: Partial<SandboxTaskPolicy>,
): SandboxTaskPolicy {
  if (!overrides) return DEFAULT_SANDBOX_TASK_POLICY;
  return {
    ...DEFAULT_SANDBOX_TASK_POLICY,
    ...overrides,
  };
}

export function resolveCheckInDelayMs(
  kvCacheTtlSeconds: number | null | undefined,
  policy: SandboxTaskPolicy = DEFAULT_SANDBOX_TASK_POLICY,
): number {
  const clamp = (ms: number) => Math.min(Math.max(ms, policy.checkInMinMs), policy.checkInCapMs);
  if (
    kvCacheTtlSeconds === null ||
    kvCacheTtlSeconds === undefined ||
    !Number.isFinite(kvCacheTtlSeconds) ||
    kvCacheTtlSeconds <= 0
  ) {
    return clamp(policy.checkInFallbackMs);
  }
  return clamp(kvCacheTtlSeconds * 1_000 - policy.checkInSafetyMarginMs);
}
