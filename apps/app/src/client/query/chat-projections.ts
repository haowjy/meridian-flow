import type {
  ProjectChatFeedPage,
  ProjectChatHelper,
  ProjectChatItem,
  ThreadListItem,
} from "@meridian/contracts/protocol";
import { type InfiniteData, notifyManager, type QueryClient } from "@tanstack/react-query";
import { projectQueryKeys } from "./project-query-keys";

export type ChatFeedData = InfiniteData<ProjectChatFeedPage>;

export type ChatWorkFilter = {
  workId?: string | null;
  excludeWorkId?: string | null;
  noWork?: boolean;
};

export function readWorkFilter(queryKey: readonly unknown[]): ChatWorkFilter | undefined {
  const candidate = queryKey[3];
  if (!candidate || typeof candidate !== "object") return undefined;
  return candidate as ChatWorkFilter;
}

export function filterMatchesWork(
  filter: ChatWorkFilter | undefined,
  patchWorkId: string | null | undefined,
): boolean {
  if (patchWorkId === undefined) return true;
  if (!filter) return true;
  if (filter.workId) {
    return patchWorkId === filter.workId || (Boolean(filter.noWork) && patchWorkId === null);
  }
  if (filter.excludeWorkId) {
    return filter.noWork
      ? patchWorkId !== null && patchWorkId !== filter.excludeWorkId
      : patchWorkId !== filter.excludeWorkId;
  }
  if (filter.noWork) {
    return patchWorkId === null;
  }
  return true;
}

export function flattenChatFeed(data: ChatFeedData | undefined): ProjectChatItem[] {
  const seen = new Set<string>();
  return (data?.pages.flatMap((page) => page.items) ?? []).filter(
    (item) => !seen.has(item.id) && !!seen.add(item.id),
  );
}

export type ChatRowPatch = {
  workId?: string | null;
  threadListItem?: (item: ThreadListItem) => ThreadListItem | null;
  projectChatItem?: (item: ProjectChatItem) => ProjectChatItem | null;
};

function patchThreadList(
  client: QueryClient,
  projectId: string,
  threadId: string,
  update: (item: ThreadListItem) => ThreadListItem | null,
): boolean {
  let matched = false;
  client.setQueryData<ThreadListItem[] | null>(projectQueryKeys.threads(projectId), (list) => {
    if (!list) return list;
    let changed = false;
    const next: ThreadListItem[] = [];
    for (const item of list) {
      if (item.id !== threadId) {
        next.push(item);
        continue;
      }
      matched = true;
      changed = true;
      const result = update(item);
      if (result) next.push(result);
    }
    return changed ? next : list;
  });
  return matched;
}

function patchFeedData(
  data: ChatFeedData | undefined,
  threadId: string,
  update: (item: ProjectChatItem) => ProjectChatItem | null,
): { next: ChatFeedData | undefined; matched: boolean } {
  if (!data) return { next: data, matched: false };
  let matched = false;
  const pages = data.pages.map((page) => {
    if (!page.items.some((item) => item.id === threadId)) return page;
    matched = true;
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
  return matched ? { next: { ...data, pages }, matched: true } : { next: data, matched: false };
}

export function patchChatRow(
  client: QueryClient,
  projectId: string | undefined,
  threadId: string,
  update: ChatRowPatch,
): { matchedFeedHashes: ReadonlySet<string>; threadsMatched: boolean } {
  const matchedFeedHashes = new Set<string>();
  let threadsMatched = false;
  notifyManager.batch(() => {
    if (update.threadListItem) {
      const threadListItem = update.threadListItem;
      if (projectId) {
        threadsMatched = patchThreadList(client, projectId, threadId, threadListItem);
      } else {
        for (const query of client.getQueryCache().findAll({ queryKey: projectQueryKeys.all })) {
          const [, id, scope] = query.queryKey;
          if (scope === "threads" && typeof id === "string") {
            if (patchThreadList(client, id, threadId, threadListItem)) {
              threadsMatched = true;
            }
          }
        }
      }
    }
    if (update.projectChatItem) {
      const projectChatItem = update.projectChatItem;
      const queries = projectId
        ? client.getQueryCache().findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })
        : client
            .getQueryCache()
            .findAll({ queryKey: projectQueryKeys.all })
            .filter((q) => q.queryKey[2] === "chat-feed");
      for (const query of queries) {
        const filter = readWorkFilter(query.queryKey);
        const rejectWork = update.workId !== undefined && !filterMatchesWork(filter, update.workId);
        let matched = false;
        client.setQueryData<ChatFeedData>(query.queryKey, (current) => {
          const result = patchFeedData(
            current,
            threadId,
            rejectWork ? () => null : projectChatItem,
          );
          matched = result.matched;
          return result.next;
        });
        if (matched && !rejectWork) {
          matchedFeedHashes.add(query.queryHash);
        }
      }
    }
  });
  return { matchedFeedHashes, threadsMatched };
}

export function patchRunningHelper(
  client: QueryClient,
  projectId: string,
  parentThreadId: string,
  helperId: string,
  nextHelper: ProjectChatHelper | null,
): { matchedFeedHashes: ReadonlySet<string> } {
  const matchedFeedHashes = new Set<string>();
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
    let matched = false;
    client.setQueryData<ChatFeedData>(query.queryKey, (current) => {
      if (!current) return current;
      let changed = false;
      const pages = current.pages.map((page) => {
        if (!page.items.some((item) => item.id === parentThreadId)) return page;
        matched = true;
        const items = page.items.map((item) => {
          if (item.id !== parentThreadId) return item;
          const existing = item.runningHelpers ?? [];
          const idx = existing.findIndex((helper) => helper.id === helperId);
          if (nextHelper === null) {
            if (idx < 0) return item;
            changed = true;
            const remaining = existing.filter((helper) => helper.id !== helperId);
            if (remaining.length === 0) {
              const { runningHelpers: _, ...rest } = item;
              return rest;
            }
            return { ...item, runningHelpers: remaining };
          }
          changed = true;
          const currentHelper = idx >= 0 ? existing[idx] : undefined;
          const merged: ProjectChatHelper = currentHelper
            ? {
                ...currentHelper,
                ...nextHelper,
                title: nextHelper.title || currentHelper.title,
              }
            : nextHelper;
          const nextHelpers =
            idx >= 0
              ? existing.map((helper, i) => (i === idx ? merged : helper))
              : [...existing, merged];
          return { ...item, runningHelpers: nextHelpers };
        });
        return changed ? { ...page, items } : page;
      });
      if (!changed) return current;
      return { ...current, pages };
    });
    if (matched) matchedFeedHashes.add(query.queryHash);
  }
  return { matchedFeedHashes };
}

export function removeChatRow(client: QueryClient, projectId: string, threadId: string): void {
  notifyManager.batch(() => {
    patchChatRow(client, projectId, threadId, {
      threadListItem: () => null,
      projectChatItem: () => null,
    });
    client.setQueriesData<ChatFeedData>(
      { queryKey: projectQueryKeys.chatFeed(projectId) },
      (current) => {
        if (!current) return current;
        let changed = false;
        const pages = current.pages.map((page) => {
          if (
            !page.items.some((item) =>
              item.runningHelpers?.some((helper) => helper.id === threadId),
            )
          ) {
            return page;
          }
          changed = true;
          return {
            ...page,
            items: page.items.map((item) => {
              if (!item.runningHelpers?.some((helper) => helper.id === threadId)) return item;
              const remaining = item.runningHelpers.filter((helper) => helper.id !== threadId);
              if (remaining.length === 0) {
                const { runningHelpers: _, ...rest } = item;
                return rest;
              }
              return { ...item, runningHelpers: remaining };
            }),
          };
        });
        return changed ? { ...current, pages } : current;
      },
    );
  });
}
