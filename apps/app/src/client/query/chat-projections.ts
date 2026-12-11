import type {
  ChatStateKind,
  ProjectChatFeedPage,
  ProjectChatHelper,
  ProjectChatItem,
  ProjectChatSummary,
  ThreadListItem,
} from "@meridian/contracts/protocol";
import {
  type InfiniteData,
  notifyManager,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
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
  const query = client.getQueryCache().find<ThreadListItem[] | null>({
    queryKey: projectQueryKeys.threads(projectId),
  });
  const list = query?.state.data;
  if (!query || !list) return false;
  const index = list.findIndex((item) => item.id === threadId);
  if (index < 0) return false;
  const item = list[index];
  if (!item) return false;
  const next = update(item);
  if (next !== item) {
    const updated = list.slice();
    if (next) updated[index] = next;
    else updated.splice(index, 1);
    query.setState({ data: updated });
  }
  return true;
}

function patchCachedFeed(
  query: Query,
  update: (item: ProjectChatItem) => ProjectChatItem | null,
): void {
  const current = query.state.data as ChatFeedData | undefined;
  if (!current) return;
  let changed = false;
  const pages = current.pages.map((page) => {
    let items: ProjectChatItem[] | undefined;
    for (const [index, item] of page.items.entries()) {
      const next = update(item);
      if (!items && next !== item) items = page.items.slice(0, index);
      if (items && next) items.push(next);
    }
    if (!items) return page;
    changed = true;
    return { ...page, items };
  });
  // Project the rows a hint covers without clearing invalidation or dating the whole feed as read.
  if (changed) query.setState({ data: { ...current, pages } });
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
        patchCachedFeed(query, (item) => {
          if (item.id !== threadId) return item;
          matched = true;
          return rejectWork ? null : projectChatItem(item);
        });
        if (matched && !rejectWork) {
          matchedFeedHashes.add(query.queryHash);
        }
      }
    }
  });
  return { matchedFeedHashes, threadsMatched };
}

function removeHelper(item: ProjectChatItem, helperId: string): ProjectChatItem {
  if (!item.runningHelpers?.some((helper) => helper.id === helperId)) return item;
  const remaining = item.runningHelpers.filter((helper) => helper.id !== helperId);
  if (remaining.length > 0) return { ...item, runningHelpers: remaining };
  const { runningHelpers: _, ...rest } = item;
  return rest;
}

export function patchRunningHelper(
  client: QueryClient,
  projectId: string,
  parentThreadId: string,
  helperId: string,
  nextHelper: ProjectChatHelper | null,
): void {
  notifyManager.batch(() => {
    for (const query of client
      .getQueryCache()
      .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
      patchCachedFeed(query, (item) => {
        if (item.id !== parentThreadId) return item;
        if (!nextHelper) return removeHelper(item, helperId);
        const existing = item.runningHelpers ?? [];
        const current = existing.find((helper) => helper.id === helperId);
        const runningHelpers = current
          ? existing.map((helper) =>
              helper === current
                ? { ...current, ...nextHelper, title: nextHelper.title || current.title }
                : helper,
            )
          : [...existing, nextHelper];
        return { ...item, runningHelpers };
      });
    }
  });
}

export function removeChatRow(client: QueryClient, projectId: string, threadId: string): void {
  patchChatRow(client, projectId, threadId, {
    threadListItem: () => null,
    projectChatItem: () => null,
  });
}

const SUMMARY_RANK: Record<ChatStateKind, number> = {
  needs_you: 0,
  working: 1,
  your_turn: 2,
};

export function canPatchChangeSummary(
  cached: ProjectChatSummary | undefined,
  prevState: ChatStateKind | undefined,
  nextState: ChatStateKind,
): boolean {
  if (!cached || !cached.hasChats) return true;
  if (nextState === cached.state) return false;
  if (SUMMARY_RANK[nextState] < SUMMARY_RANK[cached.state]) return true;
  if (prevState !== undefined && SUMMARY_RANK[prevState] > SUMMARY_RANK[cached.state]) {
    return false;
  }
  return true;
}

export function readCachedChatState(
  client: QueryClient,
  projectId: string,
  threadId: string,
): ChatStateKind | undefined {
  for (const query of client
    .getQueryCache()
    .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
    const data = query.state.data as ChatFeedData | undefined;
    if (!data) continue;
    for (const page of data.pages) {
      for (const item of page.items) {
        if (item.id === threadId) return item.chatState.state;
        const helper = item.runningHelpers?.find((candidate) => candidate.id === threadId);
        if (helper) {
          return helper.chatState.state === "needs_you" ? "needs_you" : "working";
        }
      }
    }
  }
  const threads = client.getQueryData<ThreadListItem[] | null>(projectQueryKeys.threads(projectId));
  return threads?.find((item) => item.id === threadId)?.chatState.state;
}

export function feedContainsThread(data: ChatFeedData | undefined, threadId: string): boolean {
  if (!data) return false;
  return data.pages.some((page) => page.items.some((item) => item.id === threadId));
}

export function searchFilterMatchesTitle(
  queryKey: readonly unknown[],
  title: string | null,
): boolean {
  const candidate = queryKey[3];
  if (!candidate || typeof candidate !== "object") return true;
  const search = (candidate as { search?: string | null }).search;
  if (!search) return true;
  if (!title) return false;
  return title.toLowerCase().includes(search.toLowerCase());
}
