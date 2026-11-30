export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

const MAX_KEYS = 50_000;

// Fixed-window counters held in this process: Flow runs one server replica, so no shared store. Memory is bounded by sweeping expired windows once per sweep interval and by evicting the oldest keys past MAX_KEYS
export function createRateLimiter(now: () => number = Date.now) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let nextSweepAt = 0;

  function sweep(at: number): void {
    nextSweepAt = at + 60_000;
    for (const [key, window] of windows) if (window.resetAt <= at) windows.delete(key);
    for (const key of windows.keys()) {
      if (windows.size <= MAX_KEYS) break;
      windows.delete(key);
    }
  }

  return {
    hit(policy: RateLimitPolicy, subject: string): RateLimitDecision {
      const at = now();
      if (at >= nextSweepAt) sweep(at);
      const key = `${policy.name}:${subject}`;
      let window = windows.get(key);
      if (!window || window.resetAt <= at) {
        window = { count: 0, resetAt: at + policy.windowMs };
        windows.set(key, window);
      }
      window.count += 1;
      return {
        allowed: window.count <= policy.limit,
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
      };
    },
  };
}
