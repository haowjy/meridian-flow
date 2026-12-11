import {
  type ChatState,
  type ChatStateKind,
  type ChatWorkFilter,
  matchesChatWorkFilter,
  type ProjectChatItem,
} from "@meridian/contracts/protocol";
import { useMemo } from "react";
import { effectiveChatState, usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useProjectThreads } from "@/client/query/useProjectThreads";

const ROLLUP_RANK: Record<ChatStateKind, number> = {
  needs_you: 0,
  working: 1,
  your_turn: 2,
};

export function useChatGroups(
  projectId: string,
  scopeWorkId: string | null,
  noWorkId: string | null,
  options?: { othersOpen?: boolean; openOtherActive?: boolean },
) {
  const effectiveWorkId = scopeWorkId ?? noWorkId;
  const isNoWork = effectiveWorkId === noWorkId;
  const othersOpen = options?.othersOpen ?? true;
  const openOtherActive = options?.openOtherActive ?? false;
  const scopedFilter: ChatWorkFilter = effectiveWorkId
    ? { kind: "work", workId: effectiveWorkId, ...(isNoWork ? { includeUnassigned: true } : {}) }
    : { kind: "all" };
  const othersFilter = useMemo<ChatWorkFilter>(
    () =>
      effectiveWorkId
        ? {
            kind: "excludeWork",
            workId: effectiveWorkId,
            ...(isNoWork ? { excludeUnassigned: true } : {}),
          }
        : { kind: "all" },
    [effectiveWorkId, isNoWork],
  );
  const scopedFeed = useProjectChatFeed(projectId, {
    workFilter: scopedFilter,
    pinnedFirst: true,
  });
  const othersFeed = useProjectChatFeed(projectId, {
    workFilter: othersFilter,
    pinnedFirst: true,
    enabled: effectiveWorkId !== null && (othersOpen || openOtherActive),
  });
  const { threads: allThreads } = useProjectThreads(projectId);
  const pendingSends = usePendingSendThreadIds();

  const derived = useMemo(() => {
    const states = new Map<string, ChatState>();
    const pinnedIds = new Set<string>();
    const scopedPinned: ProjectChatItem[] = [];
    const scopedRest: ProjectChatItem[] = [];
    const othersPinned: ProjectChatItem[] = [];
    const othersRest: ProjectChatItem[] = [];
    let othersState: ChatStateKind = "your_turn";
    let othersHasChats = false;

    for (const item of scopedFeed.items) {
      states.set(item.id, effectiveChatState(item.chatState, pendingSends.has(item.id)));
      for (const helper of item.runningHelpers ?? []) {
        states.set(helper.id, effectiveChatState(helper.chatState, pendingSends.has(helper.id)));
      }
      if (item.isFavorite) {
        pinnedIds.add(item.id);
        scopedPinned.push(item);
      } else {
        scopedRest.push(item);
      }
    }
    for (const item of othersFeed.items) {
      states.set(item.id, effectiveChatState(item.chatState, pendingSends.has(item.id)));
      for (const helper of item.runningHelpers ?? []) {
        states.set(helper.id, effectiveChatState(helper.chatState, pendingSends.has(helper.id)));
      }
      if (item.isFavorite) {
        pinnedIds.add(item.id);
        othersPinned.push(item);
      } else {
        othersRest.push(item);
      }
    }
    if (effectiveWorkId !== null) {
      const rollupSource = allThreads
        ? allThreads.filter((thread) => matchesChatWorkFilter(othersFilter, thread.workId ?? null))
        : othersFeed.items;
      othersHasChats = rollupSource.length > 0 || othersPinned.length + othersRest.length > 0;
      for (const item of rollupSource) {
        const state = effectiveChatState(item.chatState, pendingSends.has(item.id));
        if (ROLLUP_RANK[state.state] < ROLLUP_RANK[othersState]) {
          othersState = state.state;
        }
      }
    }
    return {
      states,
      pinnedIds,
      scopedPinned,
      scopedRest,
      othersPinned,
      othersRest,
      othersState,
      othersHasChats,
    };
  }, [scopedFeed.items, othersFeed.items, allThreads, effectiveWorkId, othersFilter, pendingSends]);

  const settled = !scopedFeed.isFetching && !othersFeed.isFetching;
  return {
    scopedFeed,
    othersFeed,
    othersHasChats: derived.othersHasChats,
    groups: {
      pinned: derived.scopedPinned,
      scoped: derived.scopedRest,
      othersPinned: derived.othersPinned,
      others: derived.othersRest,
      othersState: derived.othersState,
      states: derived.states,
    },
    pinnedIds: derived.pinnedIds,
    settled,
  };
}
