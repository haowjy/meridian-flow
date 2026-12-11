import type {
  ProjectChatFeedPage,
  ProjectChatItem,
  ThreadListItem,
} from "@meridian/contracts/protocol";
import { type InfiniteData, notifyManager, type QueryClient } from "@tanstack/react-query";
import { projectQueryKeys } from "./project-query-keys";

export type ChatFeedData = InfiniteData<ProjectChatFeedPage>;

export function flattenChatFeed(data: ChatFeedData | undefined): ProjectChatItem[] {
  const seen = new Set<string>();
  return (data?.pages.flatMap((page) => page.items) ?? []).filter(
    (item) => !seen.has(item.id) && !!seen.add(item.id),
  );
}

export type ChatRowPatch = {
  threadListItem?: (item: ThreadListItem) => ThreadListItem | null;
  projectChatItem?: (item: ProjectChatItem) => ProjectChatItem | null;
};

function patchThreadList(
  client: QueryClient,
  projectId: string,
  threadId: string,
  update: (item: ThreadListItem) => ThreadListItem | null,
): void {
  client.setQueryData<ThreadListItem[] | null>(projectQueryKeys.threads(projectId), (list) => {
    if (!list) return list;
    let changed = false;
    const next: ThreadListItem[] = [];
    for (const item of list) {
      if (item.id !== threadId) {
        next.push(item);
        continue;
      }
      changed = true;
      const result = update(item);
      if (result) next.push(result);
    }
    return changed ? next : list;
  });
}

function patchFeedData(
  data: ChatFeedData | undefined,
  threadId: string,
  update: (item: ProjectChatItem) => ProjectChatItem | null,
): ChatFeedData | undefined {
  if (!data) return data;
  let changed = false;
  const pages = data.pages.map((page) => {
    if (!page.items.some((item) => item.id === threadId)) return page;
    changed = true;
    const items: ProjectChatItem[] = [];
    for (const item of page.items) {
      if (item.id !== threadId) {
        items.push(item);
        continue;
      }
      const result = update(item);
      if (result) items.push(result);
    }
    return { ...page, items };
  });
  return changed ? { ...data, pages } : data;
}

function patchFeedQueries(
  client: QueryClient,
  queryKeyPrefix: readonly unknown[],
  threadId: string,
  update: (item: ProjectChatItem) => ProjectChatItem | null,
): boolean {
  let matched = false;
  client.setQueriesData<ChatFeedData>({ queryKey: queryKeyPrefix }, (current) => {
    const next = patchFeedData(current, threadId, update);
    if (next !== current) matched = true;
    return next;
  });
  return matched;
}

export function patchChatRow(
  client: QueryClient,
  projectId: string | undefined,
  threadId: string,
  update: ChatRowPatch,
): { feedMatched: boolean } {
  let feedMatched = false;
  notifyManager.batch(() => {
    if (update.threadListItem) {
      const threadListItem = update.threadListItem;
      if (projectId) {
        patchThreadList(client, projectId, threadId, threadListItem);
      } else {
        for (const query of client.getQueryCache().findAll({ queryKey: projectQueryKeys.all })) {
          const [, id, scope] = query.queryKey;
          if (scope === "threads" && typeof id === "string") {
            patchThreadList(client, id, threadId, threadListItem);
          }
        }
      }
    }
    if (update.projectChatItem) {
      const projectChatItem = update.projectChatItem;
      if (projectId) {
        feedMatched = patchFeedQueries(
          client,
          projectQueryKeys.chatFeed(projectId),
          threadId,
          projectChatItem,
        );
      } else {
        for (const query of client.getQueryCache().findAll({ queryKey: projectQueryKeys.all })) {
          const [, id, scope] = query.queryKey;
          if (typeof id !== "string") continue;
          if (scope === "chat-feed") {
            client.setQueryData<ChatFeedData>(query.queryKey, (current) => {
              const next = patchFeedData(current, threadId, projectChatItem);
              if (next !== current) feedMatched = true;
              return next;
            });
          }
        }
      }
    }
  });
  return { feedMatched };
}

export function removeChatRow(client: QueryClient, projectId: string, threadId: string): void {
  patchChatRow(client, projectId, threadId, {
    threadListItem: () => null,
    projectChatItem: () => null,
  });
}
