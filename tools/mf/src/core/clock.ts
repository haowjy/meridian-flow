import type { Timers } from "@meridian/thread-client";

export type Clock = Timers & { now(): number };

export const systemClock: Clock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (timer) => clearTimeout(timer),
};
