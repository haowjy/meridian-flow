import { infiniteQueryOptions, keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getProjectChatFeed } from "@/client/api/projects-api";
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
