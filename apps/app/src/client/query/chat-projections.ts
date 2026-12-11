import type {
  ChatStateKind,
  ProjectChatFeedPage,
  ProjectChatFeedSummary,
  ProjectChatHelper,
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

function adjustSummary(
  summary: ProjectChatFeedSummary,
  oldState: ChatStateKind,
  newState: ChatStateKind | null,
): ProjectChatFeedSummary {
  let { needsYouCount, workingCount } = summary;
  if (oldState === "needs_you") needsYouCount = Math.max(0, needsYouCount - 1);
  else if (oldState === "working") workingCount = Math.max(0, workingCount - 1);
  if (newState === "needs_you") needsYouCount += 1;
  else if (newState === "working") workingCount += 1;
  return { needsYouCount, workingCount };
}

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
  let oldState: ChatStateKind | null = null;
  let newState: ChatStateKind | null = null;
  const pages = data.pages.map((page) => {
    if (!page.items.some((item) => item.id === threadId)) return page;
    changed = true;
    const items: ProjectChatItem[] = [];
    for (const item of page.items) {
      if (item.id !== threadId) {
        items.push(item);
        continue;
      }
      if (oldState === null) oldState = item.chatState.state;
      const result = update(item);
      if (result) {
        newState = result.chatState.state;
        items.push(result);
      }
    }
    return { ...page, items };
  });
  if (!changed) return data;
  const firstPage = pages[0];
  if (firstPage?.summary && oldState !== null && oldState !== newState) {
    pages[0] = { ...firstPage, summary: adjustSummary(firstPage.summary, oldState, newState) };
  }
  return { ...data, pages };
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

export function patchRunningHelper(
  client: QueryClient,
  projectId: string,
  parentThreadId: string,
  helperId: string,
  nextHelper: ProjectChatHelper | null,
): { feedMatched: boolean } {
  let feedMatched = false;
  client.setQueriesData<ChatFeedData>(
    { queryKey: projectQueryKeys.chatFeed(projectId) },
    (current) => {
      if (!current) return current;
      let changed = false;
      const pages = current.pages.map((page) => {
        if (!page.items.some((item) => item.id === parentThreadId)) return page;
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
      feedMatched = true;
      return { ...current, pages };
    },
  );
  return { feedMatched };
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
