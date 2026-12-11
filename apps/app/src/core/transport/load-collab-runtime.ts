import type { CollabRuntime } from "./collab-runtime";

let cached: CollabRuntime | null = null;
let loading: Promise<CollabRuntime> | null = null;

export function cachedCollabRuntime(): CollabRuntime | null {
  return cached;
}

export function loadCollabRuntime(): Promise<CollabRuntime> {
  if (cached) return Promise.resolve(cached);
  loading ??= import("./collab-runtime").then(
    (m) => {
      cached = m.collabRuntime;
      return m.collabRuntime;
    },
    (error) => {
      loading = null;
      throw error;
    },
  );
  return loading;
}
