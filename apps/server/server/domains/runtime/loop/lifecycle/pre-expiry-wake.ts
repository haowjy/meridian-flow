import type { ThreadId } from "@meridian/contracts/runtime";
import { systemUpdate } from "../system-update.js";

export interface PreExpiryWakePolicy {
  /** Wake this long before KV cache TTL expires (ms). */
  readonly safetyMarginMs: number;
  /** Cap on wake delay even for long KV caches so hung work isn't ignored (ms). */
  readonly capMs: number;
  /** Floor on wake delay so very short TTLs don't spam wakes (ms). */
  readonly minMs: number;
  /** Fallback wake delay when the serving model has no promptCache TTL (ms). */
  readonly fallbackMs: number;
}

export const DEFAULT_PRE_EXPIRY_WAKE_POLICY: PreExpiryWakePolicy = {
  safetyMarginMs: 30_000,
  capMs: 4 * 60_000,
  minMs: 30_000,
  fallbackMs: 2 * 60_000,
};

export function resolvePreExpiryWakePolicy(
  overrides?: Partial<PreExpiryWakePolicy>,
): PreExpiryWakePolicy {
  if (!overrides) return DEFAULT_PRE_EXPIRY_WAKE_POLICY;
  return {
    ...DEFAULT_PRE_EXPIRY_WAKE_POLICY,
    ...overrides,
  };
}

export function resolvePreExpiryDelayMs(
  kvCacheTtlSeconds: number | null | undefined,
  policy: PreExpiryWakePolicy = DEFAULT_PRE_EXPIRY_WAKE_POLICY,
): number {
  const clamp = (ms: number) => Math.min(Math.max(ms, policy.minMs), policy.capMs);
  if (
    kvCacheTtlSeconds === null ||
    kvCacheTtlSeconds === undefined ||
    !Number.isFinite(kvCacheTtlSeconds) ||
    kvCacheTtlSeconds <= 0
  ) {
    return clamp(policy.fallbackMs);
  }
  return clamp(kvCacheTtlSeconds * 1_000 - policy.safetyMarginMs);
}

export interface PreExpiryWakeContributor {
  readonly name: string;
  hasWork(threadId: ThreadId): boolean;
  collectUpdate(threadId: ThreadId, nowMs: number): Promise<string | null> | string | null;
}

export interface CreatePreExpiryWakeSchedulerOptions {
  policy?: Partial<PreExpiryWakePolicy>;
  source?: string;
  contributors?: readonly PreExpiryWakeContributor[];
  enqueueSystemUpdate: (input: {
    threadId: ThreadId;
    text: string;
    idempotencyKey: string;
    source: string;
  }) => Promise<void>;
  isThreadRunning?: (threadId: ThreadId) => Promise<boolean>;
  resolveKvCacheTtlSeconds?: (threadId: ThreadId) => Promise<number | null>;
  now?: () => number;
  onError?: (
    error: unknown,
    context: { threadId: ThreadId; contributor?: string; phase: string },
  ) => void;
}

export interface PreExpiryWakeScheduler {
  readonly policy: PreExpiryWakePolicy;
  register(contributor: PreExpiryWakeContributor): () => void;
  sync(threadId: ThreadId): void;
  reset(threadId: ThreadId): void;
  close(): void;
}

interface ThreadWakeState {
  timer: ReturnType<typeof setTimeout> | null;
  generation: number;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  (timer as { unref?: () => void }).unref?.();
}

export function createPreExpiryWakeScheduler(
  options: CreatePreExpiryWakeSchedulerOptions,
): PreExpiryWakeScheduler {
  const policy = resolvePreExpiryWakePolicy(options.policy);
  const source = options.source ?? "pre_expiry_wake";
  const now = options.now ?? (() => Date.now());
  const contributors = new Set<PreExpiryWakeContributor>(options.contributors ?? []);
  const threads = new Map<ThreadId, ThreadWakeState>();
  let tickSeq = 0;
  let closed = false;

  function hasAnyWork(threadId: ThreadId): boolean {
    for (const contributor of contributors) {
      if (contributor.hasWork(threadId)) return true;
    }
    return false;
  }

  function cancelThread(threadId: ThreadId): void {
    const state = threads.get(threadId);
    if (!state) return;
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.generation += 1;
    threads.delete(threadId);
  }

  function armThread(threadId: ThreadId, existing?: ThreadWakeState): void {
    const state = existing ?? { timer: null, generation: 0 };
    if (state.timer !== null) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.generation += 1;
    const gen = state.generation;
    threads.set(threadId, state);

    void (async () => {
      let kvCacheTtlSeconds: number | null = null;
      if (options.resolveKvCacheTtlSeconds) {
        try {
          kvCacheTtlSeconds = await options.resolveKvCacheTtlSeconds(threadId);
        } catch (error) {
          options.onError?.(error, { threadId, phase: "resolve_kv_ttl" });
        }
      }

      if (closed || threads.get(threadId) !== state || state.generation !== gen) return;
      if (!hasAnyWork(threadId)) {
        cancelThread(threadId);
        return;
      }

      const delayMs = resolvePreExpiryDelayMs(kvCacheTtlSeconds, policy);
      const timer = setTimeout(() => {
        state.timer = null;
        void fireThread(threadId, state, gen);
      }, delayMs);
      unrefTimer(timer);
      state.timer = timer;
    })();
  }

  async function fireThread(
    threadId: ThreadId,
    state: ThreadWakeState,
    gen: number,
  ): Promise<void> {
    if (closed || threads.get(threadId) !== state || state.generation !== gen) return;

    try {
      const running = options.isThreadRunning ? await options.isThreadRunning(threadId) : false;
      if (closed || threads.get(threadId) !== state || state.generation !== gen) return;

      if (!running) {
        const nowMs = now();
        const snippets: string[] = [];
        for (const contributor of contributors) {
          if (!contributor.hasWork(threadId)) continue;
          try {
            const snippet = await contributor.collectUpdate(threadId, nowMs);
            if (closed || threads.get(threadId) !== state || state.generation !== gen) return;
            const trimmed = snippet?.trim();
            if (trimmed) snippets.push(trimmed);
          } catch (error) {
            options.onError?.(error, {
              threadId,
              contributor: contributor.name,
              phase: "collect_update",
            });
          }
        }

        if (snippets.length > 0) {
          tickSeq += 1;
          await options.enqueueSystemUpdate({
            threadId,
            text: systemUpdate(snippets.join("\n\n")),
            idempotencyKey: `pre-expiry-wake:${threadId}:${tickSeq}`,
            source,
          });
        }
      }
    } catch (error) {
      options.onError?.(error, { threadId, phase: "wake" });
    }

    if (closed || threads.get(threadId) !== state || state.generation !== gen) return;
    if (hasAnyWork(threadId)) {
      armThread(threadId, state);
    } else {
      cancelThread(threadId);
    }
  }

  return {
    policy,

    register(contributor: PreExpiryWakeContributor): () => void {
      contributors.add(contributor);
      return () => {
        contributors.delete(contributor);
        for (const threadId of [...threads.keys()]) {
          if (!hasAnyWork(threadId)) cancelThread(threadId);
        }
      };
    },

    sync(threadId: ThreadId): void {
      if (closed || !hasAnyWork(threadId)) {
        cancelThread(threadId);
        return;
      }
      if (threads.has(threadId)) return;
      armThread(threadId);
    },

    reset(threadId: ThreadId): void {
      if (closed || !hasAnyWork(threadId)) {
        cancelThread(threadId);
        return;
      }
      armThread(threadId, threads.get(threadId));
    },

    close(): void {
      if (closed) return;
      closed = true;
      for (const state of threads.values()) {
        if (state.timer !== null) clearTimeout(state.timer);
        state.generation += 1;
      }
      threads.clear();
      contributors.clear();
    },
  };
}
