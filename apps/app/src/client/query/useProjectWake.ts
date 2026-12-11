import type { ChatStateKind, ProjectChatSummary } from "@meridian/contracts/protocol";
import { type Query, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useOptionalThreadTransport } from "@/client/providers/TransportProvider";
import { singleFlight } from "@/lib/single-flight";
import {
  type ChatFeedData,
  canPatchChangeSummary,
  feedContainsThread,
  filterMatchesWork,
  patchChatRow,
  patchRunningHelper,
  readCachedChatState,
  readWorkFilter,
  searchFilterMatchesTitle,
} from "./chat-projections";
import { bumpLinkResolutionEpoch } from "./link-resolution-epoch";
import { projectQueryKeys } from "./project-query-keys";
import { threadSetupQueryKeys } from "./thread-query-keys";
import { invalidateAgentReads } from "./useAgentFiles";
import { invalidateMcpConnections } from "./useMcpConnections";
import { refreshDraftReads } from "./useOwnerDrafts";
import { invalidateAfterWrite } from "./when-read";

export function useProjectWake(projectId: string): void {
  const queryClient = useQueryClient();
  const transport = useOptionalThreadTransport();
  const accountId = useAccountId();
  useEffect(() => {
    if (!projectId || !transport) return;
    // A read someone else started may predate the hint's commit, so each refresh cancels and
    // restarts it.
    let active = true;
    const WAKE_COALESCE_MS = 150;
    const lastKnownState = new Map<string, ChatStateKind>();
    const offPageThreads = new Map<string, { dataUpdatedAt: number; threads: Set<string> }>();
    const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const pendingFeedThreads = new Map<string, Set<string>>();
    const queryFlights = new Map<string, (query: Query) => void>();

    const scheduleCoalescedRefresh = (
      query: Query,
      afterRefresh?: (latest: Query | undefined) => void,
    ) => {
      const hash = query.queryHash;
      let flight = queryFlights.get(hash);
      if (!flight) {
        flight = singleFlight<Query>(async (requests) => {
          if (!active) return;
          const target = requests[requests.length - 1];
          if (!target) return;
          await queryClient.invalidateQueries({
            queryKey: target.queryKey,
            exact: true,
            refetchType: "active",
          });
          if (!active) return;
          afterRefresh?.(queryClient.getQueryCache().get(hash));
        });
        queryFlights.set(hash, flight);
      }
      if (pendingTimers.has(hash)) return;
      const run = flight;
      pendingTimers.set(
        hash,
        setTimeout(() => {
          pendingTimers.delete(hash);
          if (!active) return;
          const current = queryClient.getQueryCache().get(hash);
          if (!current) return;
          if (!current.isActive()) {
            void queryClient.invalidateQueries({
              queryKey: current.queryKey,
              exact: true,
              refetchType: "none",
            });
            return;
          }
          run(current);
        }, WAKE_COALESCE_MS),
      );
    };

    const refreshChats = singleFlight(async () => {
      if (!active) return;
      offPageThreads.clear();
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: projectQueryKeys.threads(projectId),
          exact: true,
        }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.chatFeed(projectId) }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.chatSummary(projectId) }),
      ]);
    });
    const invalidateMatchingSummaries = (
      patchWorkId: string | null | undefined,
      prevState: ChatStateKind | undefined,
      nextState: ChatStateKind,
    ) => {
      for (const query of queryClient
        .getQueryCache()
        .findAll({ queryKey: projectQueryKeys.chatSummary(projectId) })) {
        if (!filterMatchesWork(readWorkFilter(query.queryKey), patchWorkId)) continue;
        const cached = query.state.data as ProjectChatSummary | undefined;
        if (!canPatchChangeSummary(cached, prevState, nextState)) continue;
        if (!query.isActive()) {
          void queryClient.invalidateQueries({
            queryKey: query.queryKey,
            exact: true,
            refetchType: "none",
          });
          continue;
        }
        scheduleCoalescedRefresh(query);
      }
    };
    const refreshDrafts = singleFlight<string | undefined>(async (drafts) => {
      if (active) await refreshDraftReads(queryClient, projectId, new Set(drafts));
    });
    const refreshAgents = singleFlight(async () => {
      if (active) await invalidateAgentReads(queryClient, projectId, accountId);
    });
    const refreshSources = () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.chatUploads(projectId) });
      bumpLinkResolutionEpoch(projectId);
    };
    const refreshComments = singleFlight(async () => {
      if (active)
        await queryClient.invalidateQueries({ queryKey: projectQueryKeys.comments(projectId) });
    });
    const unsubscribe = transport.subscribeCatalog(projectId, (hint) => {
      if (hint.type === "project-chats-hint") {
        if (
          hint.threadPatch &&
          !hint.recheckTabs &&
          !hint.threadSetupChanged &&
          !hint.removedChatIds?.length
        ) {
          const patch = hint.threadPatch;
          const prevState =
            lastKnownState.get(patch.threadId) ??
            readCachedChatState(queryClient, projectId, patch.threadId);
          if (patch.kind === "subagent" && patch.parentThreadId) {
            const nextSummaryState: ChatStateKind =
              patch.spawnStatus === "running"
                ? patch.chatState.state === "needs_you"
                  ? "needs_you"
                  : "working"
                : "your_turn";
            lastKnownState.set(patch.threadId, nextSummaryState);
            patchRunningHelper(
              queryClient,
              projectId,
              patch.parentThreadId,
              patch.threadId,
              patch.spawnStatus === "running"
                ? {
                    id: patch.threadId,
                    title: patch.title ?? "",
                    lastActivityAt: patch.lastActivityAt,
                    chatState: patch.chatState,
                    ...(patch.visibility !== undefined ? { visibility: patch.visibility } : {}),
                    ...(patch.userId !== undefined ? { userId: patch.userId } : {}),
                  }
                : null,
            );
            invalidateMatchingSummaries(patch.workId, prevState, nextSummaryState);
            return;
          }
          const nextSummaryState = patch.chatState.state;
          lastKnownState.set(patch.threadId, nextSummaryState);
          const { matchedFeedHashes, threadsMatched } = patchChatRow(
            queryClient,
            projectId,
            patch.threadId,
            {
              workId: patch.workId,
              threadListItem: (item) => ({
                ...item,
                title: patch.title,
                lastActivityAt: patch.lastActivityAt,
                updatedAt: patch.updatedAt,
                chatState: patch.chatState,
              }),
              projectChatItem: (item) => ({
                ...item,
                title: patch.title ?? item.title,
                lastActivityAt: patch.lastActivityAt,
                chatState: patch.chatState,
              }),
            },
          );
          invalidateMatchingSummaries(patch.workId, prevState, nextSummaryState);
          for (const query of queryClient
            .getQueryCache()
            .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
            if (matchedFeedHashes.has(query.queryHash)) continue;
            if (!filterMatchesWork(readWorkFilter(query.queryKey), patch.workId)) continue;
            if (!searchFilterMatchesTitle(query.queryKey, patch.title)) continue;
            if (!query.isActive()) {
              void queryClient.invalidateQueries({
                queryKey: query.queryKey,
                exact: true,
                refetchType: "none",
              });
              continue;
            }
            const knownOffPage = offPageThreads.get(query.queryHash);
            if (knownOffPage) {
              if (knownOffPage.dataUpdatedAt !== query.state.dataUpdatedAt) {
                offPageThreads.delete(query.queryHash);
              } else if (knownOffPage.threads.has(patch.threadId)) {
                continue;
              }
            }
            let tracked = pendingFeedThreads.get(query.queryHash);
            if (!tracked) {
              tracked = new Set();
              pendingFeedThreads.set(query.queryHash, tracked);
            }
            tracked.add(patch.threadId);
            scheduleCoalescedRefresh(query, (latest) => {
              const checked = pendingFeedThreads.get(query.queryHash);
              pendingFeedThreads.delete(query.queryHash);
              if (!latest || !checked) return;
              const data = latest.state.data as ChatFeedData | undefined;
              const existing = offPageThreads.get(query.queryHash);
              const threads =
                existing && existing.dataUpdatedAt === latest.state.dataUpdatedAt
                  ? existing.threads
                  : new Set<string>();
              for (const id of checked) {
                if (feedContainsThread(data, id)) threads.delete(id);
                else threads.add(id);
              }
              if (threads.size > 0) {
                offPageThreads.set(query.queryHash, {
                  dataUpdatedAt: latest.state.dataUpdatedAt,
                  threads,
                });
              } else {
                offPageThreads.delete(query.queryHash);
              }
            });
          }
          if (!threadsMatched) {
            void queryClient.invalidateQueries({
              queryKey: projectQueryKeys.threads(projectId),
              exact: true,
            });
          }
          return;
        }
        refreshChats();
        if (hint.threadSetupChanged) {
          const [snapshot, binding, preview] = threadSetupQueryKeys(hint.threadSetupChanged);
          // The snapshot does not refetch on mount, even when invalidated.
          void invalidateAfterWrite(queryClient, { queryKey: snapshot, refetchType: "all" });
          void invalidateAfterWrite(queryClient, { queryKey: binding });
          void invalidateAfterWrite(queryClient, { queryKey: preview });
        }
        if (hint.recheckTabs) {
          refreshDrafts(undefined);
          refreshSources();
          refreshComments();
          refreshAgents();
          void invalidateMcpConnections(queryClient, accountId);
        }
      } else if (hint.type === "draft-hint") {
        refreshDrafts(hint.draft);
      } else if (hint.type === "chat-uploads-hint") {
        refreshSources();
      } else if (hint.type === "comments-hint") {
        refreshComments();
      } else if (hint.type === "agent-files-hint") {
        refreshAgents();
      } else if (hint.type === "mcp-connections-hint") {
        void invalidateMcpConnections(queryClient, accountId);
      }
    });
    return () => {
      active = false;
      for (const timer of pendingTimers.values()) clearTimeout(timer);
      pendingTimers.clear();
      pendingFeedThreads.clear();
      unsubscribe();
    };
  }, [projectId, queryClient, transport, accountId]);
}
