import type { ChatState, ChatStateKind, ProjectChatItem } from "@meridian/contracts/protocol";
import { useMemo } from "react";
import { effectiveChatState, usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed, useProjectChatSummary } from "@/client/query/useProjectChatFeed";

const ROLLUP_RANK: Record<ChatStateKind, number> = {
  needs_you: 0,
  working: 1,
  your_turn: 2,
};

export function useChatGroups(
  projectId: string,
  scopeWorkId: string | null,
  noWorkId: string | null,
  options?: { othersOpen?: boolean; openOtherActive?: boolean; includeOthersSummary?: boolean },
) {
  const effectiveWorkId = scopeWorkId ?? noWorkId;
  const isNoWork = effectiveWorkId === noWorkId;
  const othersOpen = options?.othersOpen ?? true;
  const openOtherActive = options?.openOtherActive ?? false;
  const includeOthersSummary = options?.includeOthersSummary ?? false;
  const scopedFeed = useProjectChatFeed(projectId, false, null, effectiveWorkId, {
    noWork: isNoWork,
    pinnedFirst: true,
  });
  const othersSummary = useProjectChatSummary(projectId, {
    excludeWorkId: effectiveWorkId,
    noWork: isNoWork,
    enabled: includeOthersSummary && effectiveWorkId !== null,
  });
  const othersFeed = useProjectChatFeed(projectId, false, null, null, {
    excludeWorkId: effectiveWorkId,
    noWork: isNoWork,
    pinnedFirst: true,
    enabled: effectiveWorkId !== null && (othersOpen || openOtherActive),
  });
  const pendingSends = usePendingSendThreadIds();

  const summary = othersSummary.data;

  const derived = useMemo(() => {
    const states = new Map<string, ChatState>();
    const pinnedIds = new Set<string>();
    const scopedPinned: ProjectChatItem[] = [];
    const scopedRest: ProjectChatItem[] = [];
    const othersPinned: ProjectChatItem[] = [];
    const othersRest: ProjectChatItem[] = [];
    let othersState: ChatStateKind = summary?.state ?? "your_turn";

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
      const pending = pendingSends.has(item.id);
      const state = effectiveChatState(item.chatState, pending);
      states.set(item.id, state);
      for (const helper of item.runningHelpers ?? []) {
        states.set(helper.id, effectiveChatState(helper.chatState, pendingSends.has(helper.id)));
      }
      if (summary) {
        if (pending && ROLLUP_RANK.working < ROLLUP_RANK[othersState]) othersState = "working";
      } else if (ROLLUP_RANK[state.state] < ROLLUP_RANK[othersState]) {
        othersState = state.state;
      }
      if (item.isFavorite) {
        pinnedIds.add(item.id);
        othersPinned.push(item);
      } else {
        othersRest.push(item);
      }
    }
    return { states, pinnedIds, scopedPinned, scopedRest, othersPinned, othersRest, othersState };
  }, [scopedFeed.items, othersFeed.items, summary, pendingSends]);

  const settled = !scopedFeed.isFetching && !othersFeed.isFetching;
  const othersHasChats = Boolean(
    summary?.hasChats || derived.othersPinned.length + derived.othersRest.length > 0,
  );
  return {
    scopedFeed,
    othersFeed,
    othersHasChats,
    failed: scopedFeed.isError && !scopedFeed.data,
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
