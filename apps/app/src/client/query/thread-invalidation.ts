import type { QueryClient } from "@tanstack/react-query";
import { invalidateProjectChatFeed } from "./project-invalidation";
import { projectQueryKeys } from "./project-query-keys";
import { threadQueryKeys } from "./thread-query-keys";

export function invalidateThreadKeys(
  client: QueryClient,
  threadId: string,
  skipSnapshot = false,
): Promise<void> {
  const snapshotKey = threadQueryKeys.snapshot(threadId);
  return client.invalidateQueries({
    queryKey: threadQueryKeys.thread(threadId),
    predicate: skipSnapshot ? ({ queryKey }) => queryKey[2] !== snapshotKey[2] : undefined,
  });
}

export function invalidateThreadProjectionDependencies(
  client: QueryClient,
  {
    threadId,
    projectId,
    skipSnapshot,
  }: {
    threadId: string;
    projectId: string;
    skipSnapshot?: boolean;
  },
): void {
  void invalidateThreadKeys(client, threadId, skipSnapshot);
  void client.invalidateQueries({ queryKey: projectQueryKeys.threads(projectId), exact: true });
  void invalidateProjectChatFeed(client, projectId);
}
