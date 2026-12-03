import { useEffect, useMemo } from "react";
import { useCommands } from "@/client/commands/driver-context";
import { projectPinnedChats } from "@/client/query/chat-commands";
import { usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { groupChats } from "./chat-groups";

export function useChatGroups(
  projectId: string,
  scopeWorkId: string | null,
  noWorkId: string | null,
) {
  const { threads, isError } = useProjectThreads(projectId);
  const pendingSends = usePendingSendThreadIds();
  const favoriteFeed = useProjectChatFeed(projectId, true);
  const records = useCommands();
  const pinnedIds = useMemo(
    () =>
      projectPinnedChats(
        records,
        favoriteFeed.items.map((item) => item.id),
      ),
    [records, favoriteFeed.items],
  );
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = favoriteFeed;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && !isFetchNextPageError) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);
  const groups = useMemo(
    () => groupChats(threads ?? [], scopeWorkId ?? noWorkId, noWorkId, pinnedIds, pendingSends),
    [threads, scopeWorkId, noWorkId, pinnedIds, pendingSends],
  );
  const settled = threads !== null && !favoriteFeed.isFetching && !favoriteFeed.hasNextPage;
  return { threads, failed: isError, groups, pinnedIds, settled };
}
