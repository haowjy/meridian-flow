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
  const { scopedFilter, othersFilter } = useMemo((): {
    scopedFilter: ChatWorkFilter;
    othersFilter: ChatWorkFilter | null;
  } => {
    if (!effectiveWorkId) return { scopedFilter: { kind: "all" }, othersFilter: null };
    return {
      scopedFilter: {
        kind: "work",
        workId: effectiveWorkId,
        ...(isNoWork ? { includeUnassigned: true } : {}),
      },
      othersFilter: {
        kind: "excludeWork",
        workId: effectiveWorkId,
        ...(isNoWork ? { excludeUnassigned: true } : {}),
      },
    };
  }, [effectiveWorkId, isNoWork]);
  const scopedFeed = useProjectChatFeed(projectId, {
    workFilter: scopedFilter,
    pinnedFirst: true,
  });
  const othersFeed = useProjectChatFeed(projectId, {
    workFilter: othersFilter ?? undefined,
    pinnedFirst: true,
    enabled: othersFilter !== null && (othersOpen || openOtherActive),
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
    const otherThreads = othersFilter
      ? (allThreads ?? []).filter((thread) =>
          matchesChatWorkFilter(othersFilter, thread.workId ?? null),
        )
      : [];
    for (const thread of otherThreads) {
      const state = effectiveChatState(thread.chatState, pendingSends.has(thread.id));
      if (ROLLUP_RANK[state.state] < ROLLUP_RANK[othersState]) othersState = state.state;
    }
    return {
      states,
      pinnedIds,
      scopedPinned,
      scopedRest,
      othersPinned,
      othersRest,
      othersState,
      othersHasChats: otherThreads.length + othersPinned.length + othersRest.length > 0,
    };
  }, [scopedFeed.items, othersFeed.items, allThreads, othersFilter, pendingSends]);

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
