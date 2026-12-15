export interface SandboxTaskPolicy {
  /** Auto-detach threshold for synchronous wait when no timeoutMs is given (ms). */
  readonly detachAfterMs: number;
  /** Maximum sync wait threshold a caller can request before auto-detaching (ms). */
  readonly maxSyncWaitMs: number;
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
