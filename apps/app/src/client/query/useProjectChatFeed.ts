import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { useMemo } from "react";

import { getProjectChatFeed, getProjectChatSummary } from "@/client/api/projects-api";
import { useCommands } from "@/client/commands/driver-context";
import { projectChats } from "./chat-commands";
import { flattenChatFeed } from "./chat-projections";
import { type ProjectChatFeedFilter, projectQueryKeys } from "./project-query-keys";

export type ProjectChatFeedOptions = {
  excludeWorkId?: string | null;
  noWork?: boolean;
  pinnedFirst?: boolean;
  enabled?: boolean;
};

export type ProjectChatSummaryOptions = {
  excludeWorkId?: string | null;
  noWork?: boolean;
  enabled?: boolean;
};

function sameChatFeedScope(a: ProjectChatFeedFilter, b: ProjectChatFeedFilter): boolean {
  return (
    (a.favorite ?? false) === (b.favorite ?? false) &&
    (a.workId ?? null) === (b.workId ?? null) &&
    (a.excludeWorkId ?? null) === (b.excludeWorkId ?? null) &&
    (a.noWork ?? false) === (b.noWork ?? false) &&
    (a.pinnedFirst ?? false) === (b.pinnedFirst ?? false)
  );
}

export function projectChatFeedQueryOptions(
  projectId: string,
  favorite = false,
  search: string | null = null,
  workId: string | null = null,
  options?: ProjectChatFeedOptions,
) {
  const excludeWorkId = options?.excludeWorkId ?? null;
  const noWork = options?.noWork ?? false;
  const pinnedFirst = options?.pinnedFirst ?? false;
  const filter: ProjectChatFeedFilter = {
    favorite,
    search,
    workId,
    ...(excludeWorkId ? { excludeWorkId } : {}),
    ...(noWork ? { noWork } : {}),
    ...(pinnedFirst ? { pinnedFirst } : {}),
  };
  return infiniteQueryOptions({
    queryKey: projectQueryKeys.chatFeedFilter(projectId, filter),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      getProjectChatFeed(projectId, pageParam, signal, favorite, search, workId, {
        excludeWorkId,
        noWork,
        pinnedFirst,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    // Keep a fresh closure per call so QueryObserver does not reuse a memoized placeholder across scope changes.
    placeholderData:
      options?.enabled === false
        ? undefined
        : (previousData, previousQuery) => {
            if (!previousData || !previousQuery) return undefined;
            const prevKey = previousQuery.queryKey;
            if (prevKey[1] !== projectId) return undefined;
            const prevFilter = prevKey[3];
            if (!sameChatFeedScope(prevFilter, filter)) return undefined;
            if ((prevFilter.search ?? null) === (filter.search ?? null)) return undefined;
            if (!previousData.pages.some((page) => page.items.length > 0)) return undefined;
            return previousData;
          },
    retry: false,
  });
}

export function projectChatSummaryQueryOptions(
  projectId: string,
  options?: ProjectChatSummaryOptions,
) {
  const excludeWorkId = options?.excludeWorkId ?? null;
  const noWork = options?.noWork ?? false;
  return queryOptions({
    queryKey: projectQueryKeys.chatSummaryFilter(projectId, {
      ...(excludeWorkId ? { excludeWorkId } : {}),
      ...(noWork ? { noWork } : {}),
    }),
    queryFn: ({ signal }) => getProjectChatSummary(projectId, { excludeWorkId, noWork }, signal),
    retry: false,
  });
}

export function useProjectChatFeed(
  projectId: string,
  favorite = false,
  search: string | null = null,
  workId: string | null = null,
  options?: ProjectChatFeedOptions,
) {
  const query = useInfiniteQuery({
    ...projectChatFeedQueryOptions(projectId, favorite, search, workId, options),
    enabled: (options?.enabled ?? true) && Boolean(projectId),
  });
  const records = useCommands();
  const items = useMemo(
    () =>
      projectChats(records, flattenChatFeed(query.data)).filter(
        (item) => !favorite || item.isFavorite,
      ),
    [records, query.data, favorite],
  );
  return { ...query, items };
}

export function useProjectChatSummary(projectId: string, options?: ProjectChatSummaryOptions) {
  return useQuery({
    ...projectChatSummaryQueryOptions(projectId, options),
    enabled: (options?.enabled ?? true) && Boolean(projectId),
  });
}
