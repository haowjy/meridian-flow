import type { UserId } from "@meridian/contracts";
import type { SandboxUsageOwner } from "../../../shared/usage-owner.js";

const DEFAULT_FLUSH_INTERVAL_MS = 5 * 60_000;

export type SandboxCreditDebitInput = SandboxUsageOwner & {
  millicredits: string;
  usageEventId: string;
};

export type SandboxCreditDebit = (input: SandboxCreditDebitInput) => Promise<unknown>;

export interface CreateSandboxUsageMeterOptions {
  debit: SandboxCreditDebit;
  /** Flat active-time rate while a writer has at least one active sandbox lease. <= 0 disables debiting. */
  millicreditsPerSecond: number;
  flushIntervalMs?: number;
  now?: () => number;
  onError?: (error: unknown, writerId: UserId) => void;
}

export interface SandboxUsageMeter {
  onActiveChange(writerId: UserId, active: boolean): void;
  close(): Promise<void>;
}

interface ActiveWriterWindow {
  readonly writerId: UserId;
  readonly windowStartMs: number;
  lastFlushMs: number;
  seq: number;
  timer: ReturnType<typeof setInterval> | null;
}

export function createSandboxUsageMeter(
  options: CreateSandboxUsageMeterOptions,
): SandboxUsageMeter {
  const {
    debit,
    millicreditsPerSecond,
    flushIntervalMs = DEFAULT_FLUSH_INTERVAL_MS,
    now = Date.now,
    onError,
  } = options;

  const active = new Map<UserId, ActiveWriterWindow>();
  const pendingFlushes = new Set<Promise<void>>();
  let closed = false;

  function flushWindow(state: ActiveWriterWindow): void {
    const current = now();
    const elapsedMs = Math.max(0, current - state.lastFlushMs);
    state.lastFlushMs = current;
    if (millicreditsPerSecond <= 0 || elapsedMs <= 0) return;

    const millicredits = Math.ceil((elapsedMs * millicreditsPerSecond) / 1000 - 1e-9);
    if (millicredits <= 0) return;

    const seq = state.seq;
    state.seq += 1;
    const usageEventId = `sandbox:${state.writerId}:${state.windowStartMs}:${seq}`;
    const task = Promise.resolve()
      .then(() =>
        debit({
          userId: state.writerId,
          sandbox: true,
          millicredits: String(millicredits),
          usageEventId,
        }),
      )
      .then(
        () => undefined,
        (error) => {
          onError?.(error, state.writerId);
        },
      );
    pendingFlushes.add(task);
    void task.finally(() => {
      pendingFlushes.delete(task);
    });
  }

  function stopTimer(state: ActiveWriterWindow): void {
    if (state.timer !== null) {
      clearInterval(state.timer);
      state.timer = null;
    }
  }

  return {
    onActiveChange(writerId: UserId, isActive: boolean) {
      if (isActive) {
        if (closed || active.has(writerId)) return;
        const startedAt = now();
        const state: ActiveWriterWindow = {
          writerId,
          windowStartMs: startedAt,
          lastFlushMs: startedAt,
          seq: 0,
          timer: null,
        };
        if (millicreditsPerSecond > 0 && flushIntervalMs > 0) {
          const timer = setInterval(() => {
            if (active.get(writerId) !== state) return;
            flushWindow(state);
          }, flushIntervalMs);
          (timer as { unref?: () => void }).unref?.();
          state.timer = timer;
        }
        active.set(writerId, state);
        return;
      }

      const state = active.get(writerId);
      if (!state) return;
      active.delete(writerId);
      stopTimer(state);
      flushWindow(state);
    },

    async close() {
      closed = true;
      const snapshot = [...active.values()];
      active.clear();
      for (const state of snapshot) {
        stopTimer(state);
        flushWindow(state);
      }
      await Promise.all([...pendingFlushes]);
    },
  };
}
