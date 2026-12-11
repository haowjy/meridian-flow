import {
  infiniteQueryOptions,
  keepPreviousData,
  queryOptions,
  useInfiniteQuery,
  useQuery,
} from "@tanstack/react-query";
import { useMemo } from "react";

import { getProjectChatFeed, getProjectChatSummary } from "@/client/api/projects-api";
import { useCommands } from "@/client/commands/driver-context";
import { projectChats } from "./chat-commands";
import { flattenChatFeed } from "./chat-projections";
import { projectQueryKeys } from "./project-query-keys";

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
  return infiniteQueryOptions({
    queryKey: projectQueryKeys.chatFeedFilter(projectId, {
      favorite,
      search,
      workId,
      ...(excludeWorkId ? { excludeWorkId } : {}),
      ...(noWork ? { noWork } : {}),
      ...(pinnedFirst ? { pinnedFirst } : {}),
    }),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      getProjectChatFeed(projectId, pageParam, signal, favorite, search, workId, {
        excludeWorkId,
        noWork,
        pinnedFirst,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    placeholderData: keepPreviousData,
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
    placeholderData: keepPreviousData,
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
