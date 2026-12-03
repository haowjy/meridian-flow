export const threadQueryKeys = {
  all: ["threads"] as const,
  thread: (threadId: string) => ["threads", threadId] as const,
  snapshot: (threadId: string) => ["threads", threadId, "snapshot"] as const,
  agent: (threadId: string | null) => ["threads", threadId, "agent"] as const,
  swapPreview: (threadId: string) => ["threads", threadId, "swap-preview"] as const,
  skills: (threadId: string) => ["threads", threadId, "skills"] as const,
  liveLineageRoot: (threadId: string) => ["threads", threadId, "live-lineage"] as const,
  liveLineage: (threadId: string, turnId: string) =>
    ["threads", threadId, "live-lineage", turnId] as const,
  workProjectionCursor: (threadId: string) =>
    ["threads", threadId, "work-projection-cursor"] as const,
};

export function threadSetupQueryKeys(threadId: string) {
  return [
    threadQueryKeys.snapshot(threadId),
    threadQueryKeys.agent(threadId),
    threadQueryKeys.swapPreview(threadId),
  ] as const;
}
