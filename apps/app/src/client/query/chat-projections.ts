import {
  type ChatWorkFilter,
  matchesChatWorkFilter,
  type ProjectChatFeedPage,
  type ProjectChatHelper,
  type ProjectChatItem,
  type ThreadListItem,
} from "@meridian/contracts/protocol";
import {
  type InfiniteData,
  notifyManager,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import { type ProjectChatFeedFilter, projectQueryKeys } from "./project-query-keys";

export type ChatFeedData = InfiniteData<ProjectChatFeedPage>;

export function readWorkFilter(queryKey: readonly unknown[]): ChatWorkFilter | undefined {
  const candidate = queryKey[3];
  if (!candidate || typeof candidate !== "object") return undefined;
  return (candidate as ProjectChatFeedFilter).workFilter;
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

function patchThreadListWhere(
  client: QueryClient,
  projectId: string,
  match: (item: ThreadListItem) => boolean,
  update: (item: ThreadListItem) => ThreadListItem | null,
): { listFound: boolean; matchedIds: Set<string> } {
  const matchedIds = new Set<string>();
  const query = client.getQueryCache().find<ThreadListItem[] | null>({
    queryKey: projectQueryKeys.threads(projectId),
    exact: true,
  });
  const list = query?.state.data;
  if (!query || !list) return { listFound: false, matchedIds };
  let updated: ThreadListItem[] | undefined;
  for (const [index, item] of list.entries()) {
    if (!match(item)) {
      if (updated) updated.push(item);
      continue;
    }
    matchedIds.add(item.id);
    const next = update(item);
    if (!updated && next !== item) updated = list.slice(0, index);
    if (updated && next) updated.push(next);
  }
  if (updated) query.setState({ data: updated });
  return { listFound: true, matchedIds };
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
      const projectIds = projectId
        ? [projectId]
        : client
            .getQueryCache()
            .findAll({ queryKey: projectQueryKeys.all })
            .flatMap((q) =>
              q.queryKey[2] === "threads" && typeof q.queryKey[1] === "string"
                ? [q.queryKey[1]]
                : [],
            );
      for (const id of projectIds) {
        if (
          patchThreadListWhere(client, id, (item) => item.id === threadId, threadListItem)
            .matchedIds.size > 0
        ) {
          threadsMatched = true;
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
        const rejectWork =
          update.workId !== undefined &&
          !matchesChatWorkFilter(readWorkFilter(query.queryKey), update.workId);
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

export function patchDraftToReview(
  client: QueryClient,
  projectId: string,
  draftId: string,
  toReview: number,
): void {
  notifyManager.batch(() => {
    const { listFound, matchedIds } = patchThreadListWhere(
      client,
      projectId,
      (item) => item.draftId === draftId,
      (item) =>
        item.chatState.toReview === toReview
          ? item
          : { ...item, chatState: { ...item.chatState, toReview } },
    );
    if (!listFound) {
      // ProjectChatItem has no draftId; without the cached thread list we cannot map draft -> chat.
      void client.invalidateQueries({ queryKey: projectQueryKeys.chatFeed(projectId) });
      return;
    }
    if (matchedIds.size === 0) return;
    for (const query of client
      .getQueryCache()
      .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
      patchCachedFeed(query, (item) =>
        matchedIds.has(item.id) && item.chatState.toReview !== toReview
          ? { ...item, chatState: { ...item.chatState, toReview } }
          : item,
      );
    }
  });
}
