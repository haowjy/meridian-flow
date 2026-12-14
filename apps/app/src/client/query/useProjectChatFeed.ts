import type { ChatWorkFilter } from "@meridian/contracts/protocol";
import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { getProjectChatFeed } from "@/client/api/projects-api";
import { useCommands } from "@/client/commands/driver-context";
import { HINT_BACKED_QUERY } from "./AppQueryProvider";
import { projectChats } from "./chat-commands";
import { flattenChatFeed } from "./chat-projections";
import { type ProjectChatFeedFilter, projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

export type ProjectChatFeedOptions = {
  workFilter?: ChatWorkFilter;
  search?: string | null;
  pinnedFirst?: boolean;
  enabled?: boolean;
};

export function projectChatFeedQueryOptions(projectId: string, options?: ProjectChatFeedOptions) {
  const workFilter = options?.workFilter ?? { kind: "all" };
  const search = options?.search ?? null;
  const pinnedFirst = options?.pinnedFirst ?? false;
  const filter: ProjectChatFeedFilter = {
    workFilter,
    search,
    ...(pinnedFirst ? { pinnedFirst } : {}),
  };
  return infiniteQueryOptions({
    queryKey: projectQueryKeys.chatFeedFilter(projectId, filter),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) =>
      getProjectChatFeed(projectId, {
        cursor: pageParam,
        search,
        workFilter,
        pinnedFirst,
        signal,
      }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    ...HINT_BACKED_QUERY,
    // Keep prior search results dimmed while the next search query loads.
    placeholderData:
      options?.enabled === false || !search
        ? undefined
        : (previousData, previousQuery) =>
            previousQuery?.queryKey[1] === projectId &&
            previousData?.pages.some((page) => page.items.length > 0)
              ? previousData
              : undefined,
    retry: false,
  });
}

export function useProjectChatFeed(projectId: string, options?: ProjectChatFeedOptions) {
  const query = useInfiniteQuery({
    ...projectChatFeedQueryOptions(projectId, options),
    enabled: projectReadEnabled((options?.enabled ?? true) && Boolean(projectId)),
  });
  const records = useCommands();
  const items = useMemo(
    () => projectChats(records, flattenChatFeed(query.data)),
    [records, query.data],
  );
  return { ...query, items };
}
