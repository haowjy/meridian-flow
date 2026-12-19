import { matchesChatWorkFilter, type ThreadSnapshotResponse } from "@meridian/contracts/protocol";
import { type Query, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAccountId } from "@/client/account/account-context";
import { getNoteChapterLink } from "@/client/api/note-links-api";
import { useOptionalThreadTransport } from "@/client/providers/TransportProvider";
import { singleFlight } from "@/lib/single-flight";
import { invalidateAgentReads } from "./agent-files-cache";
import {
  patchChatRow,
  patchDraftToReview,
  patchRunningHelper,
  readWorkFilter,
} from "./chat-projections";
import { bumpLinkResolutionEpoch } from "./link-resolution-epoch";
import { projectQueryKeys } from "./project-query-keys";
import { threadQueryKeys, threadSetupQueryKeys } from "./thread-query-keys";
import { invalidateMcpConnections } from "./useMcpConnections";
import { refreshDraftReads } from "./useOwnerDrafts";
import { useIsProjectPendingCreation } from "./useProjectCreation";
import { patchNoteChapterLinkInCache } from "./useProjectNoteLinks";
import { invalidateAfterWrite } from "./when-read";
import { patchWorkLastActivity, refreshWorksSnapshotSince } from "./works-projection-acquisition";

export function useProjectWake(projectId: string): void {
  const queryClient = useQueryClient();
  const transport = useOptionalThreadTransport();
  const accountId = useAccountId();
  const pendingCreation = useIsProjectPendingCreation(projectId);
  useEffect(() => {
    if (!projectId || !transport || pendingCreation) return;
    // A read someone else started may predate the hint's commit, so each refresh cancels and
    // restarts it.
    let active = true;
    const pendingChatReads = new Set<Query>();
    let chatWakeTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshChatQueries = singleFlight<readonly Query[]>(async (batches) => {
      if (!active) return;
      await Promise.all(
        [...new Set(batches.flat())].map((query) =>
          invalidateAfterWrite(queryClient, { queryKey: query.queryKey, exact: true }),
        ),
      );
    });
    const scheduleChatRefresh = (query: Query) => {
      void queryClient.invalidateQueries({
        queryKey: query.queryKey,
        exact: true,
        refetchType: "none",
      });
      if (!query.isActive()) return;
      pendingChatReads.add(query);
      chatWakeTimer ??= setTimeout(() => {
        chatWakeTimer = undefined;
        const reads = [...pendingChatReads];
        pendingChatReads.clear();
        refreshChatQueries(reads);
      }, 150);
    };

    const refreshChats = singleFlight(async () => {
      if (!active) return;
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: projectQueryKeys.threads(projectId),
          exact: true,
        }),
        queryClient.invalidateQueries({ queryKey: projectQueryKeys.chatFeed(projectId) }),
      ]);
    });
    const refreshWorks = singleFlight(async () => {
      if (active) await refreshWorksSnapshotSince(queryClient, projectId, Date.now());
    });
    const refreshSpaces = singleFlight<string>(async (targetIds) => {
      if (!active) return;
      const uniqueIds = new Set(targetIds);
      await Promise.all([
        invalidateAfterWrite(queryClient, { queryKey: projectQueryKeys.list, exact: true }),
        ...[...uniqueIds].flatMap((id) => [
          invalidateAfterWrite(queryClient, {
            queryKey: projectQueryKeys.detail(id),
            exact: true,
          }),
          invalidateAfterWrite(queryClient, {
            queryKey: projectQueryKeys.members(id),
            exact: true,
          }),
        ]),
      ]);
    });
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
    const refreshNotes = singleFlight(async () => {
      if (active)
        await queryClient.invalidateQueries({ queryKey: projectQueryKeys.noteLinks(projectId) });
    });
    const refreshNoteChapterLink = singleFlight<{ noteId: string; draftId?: string }>(
      async (items) => {
        if (!active) return;
        const cached = queryClient.getQueriesData({
          queryKey: projectQueryKeys.noteLinks(projectId),
        });
        const cachedDrafts = new Set<string>();
        for (const [queryKey] of cached) {
          const draftKey = queryKey[3];
          if (typeof draftKey === "string") cachedDrafts.add(draftKey);
        }
        if (cachedDrafts.size === 0) return;

        const jobs = new Map<string, { noteId: string; draftKey: string }>();
        for (const item of items) {
          if (item.draftId) {
            if (cachedDrafts.has(item.draftId)) {
              jobs.set(`${item.noteId}\0${item.draftId}`, {
                noteId: item.noteId,
                draftKey: item.draftId,
              });
            }
          } else {
            for (const draftKey of cachedDrafts) {
              jobs.set(`${item.noteId}\0${draftKey}`, { noteId: item.noteId, draftKey });
            }
          }
        }
        await Promise.all(
          [...jobs.values()].map(async ({ noteId, draftKey }) => {
            if (!active) return;
            try {
              const result = await getNoteChapterLink(
                projectId,
                noteId,
                draftKey === "live" ? null : draftKey,
              );
              if (!active) return;
              patchNoteChapterLinkInCache(
                queryClient,
                projectId,
                noteId,
                result ? { kind: "set", chapterLink: result.chapterLink } : { kind: "remove" },
                draftKey,
              );
            } catch {
              // Ignore transient network errors; next hint or tree version will refresh.
            }
          }),
        );
      },
    );
    const unsubscribe = transport.subscribeCatalog(projectId, (hint) => {
      if (hint.type === "project-chats-hint") {
        if (
          hint.threadPatch &&
          !hint.recheckTabs &&
          !hint.threadSetupChanged &&
          !hint.removedChatIds?.length
        ) {
          const patch = hint.threadPatch;
          if (patch.workId) {
            patchWorkLastActivity(queryClient, projectId, patch.workId, patch.lastActivityAt);
          }
          if (patch.workId !== undefined || patch.draftId !== undefined) {
            queryClient.setQueryData<ThreadSnapshotResponse>(
              threadQueryKeys.snapshot(patch.threadId),
              (current) => {
                if (!current) return current;
                const workId = patch.workId === undefined ? current.thread.workId : patch.workId;
                const draftId =
                  patch.draftId === undefined ? current.thread.draftId : patch.draftId;
                return workId === current.thread.workId && draftId === current.thread.draftId
                  ? current
                  : { ...current, thread: { ...current.thread, workId, draftId } };
              },
            );
          }
          if (patch.kind === "subagent" && patch.parentThreadId) {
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
            return;
          }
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
                ...(patch.workId !== undefined ? { workId: patch.workId } : {}),
                ...(patch.draftId !== undefined ? { draftId: patch.draftId } : {}),
                ...(patch.work !== undefined ? { work: patch.work } : {}),
              }),
              projectChatItem: (item) => ({
                ...item,
                title: patch.title ?? item.title,
                lastActivityAt: patch.lastActivityAt,
                chatState: patch.chatState,
                ...(patch.work !== undefined ? { work: patch.work } : {}),
              }),
            },
          );
          for (const query of queryClient
            .getQueryCache()
            .findAll({ queryKey: projectQueryKeys.chatFeed(projectId) })) {
            if (matchedFeedHashes.has(query.queryHash)) continue;
            if (!matchesChatWorkFilter(readWorkFilter(query.queryKey), patch.workId)) continue;
            scheduleChatRefresh(query);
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
          refreshSpaces(projectId);
          refreshWorks();
          refreshDrafts(undefined);
          refreshSources();
          refreshComments();
          refreshNotes();
          refreshAgents();
          void invalidateMcpConnections(queryClient, accountId);
        }
      } else if (hint.type === "project-works-hint") {
        refreshWorks();
        // Chat rows embed their Work's title, and deleting or restoring a Work moves its chats.
        refreshChats();
      } else if (hint.type === "spaces-hint") {
        refreshSpaces(hint.spaceId);
      } else if (hint.type === "draft-hint") {
        if (hint.toReview !== undefined) {
          patchDraftToReview(queryClient, projectId, hint.draft, hint.toReview);
        }
        refreshDrafts(hint.draft);
      } else if (hint.type === "chat-uploads-hint") {
        refreshSources();
      } else if (hint.type === "comments-hint") {
        refreshComments();
      } else if (hint.type === "notes-hint") {
        if (hint.note) refreshNoteChapterLink({ noteId: hint.note, draftId: hint.draft });
        else refreshNotes();
      } else if (hint.type === "agent-files-hint") {
        refreshAgents();
      } else if (hint.type === "mcp-connections-hint") {
        void invalidateMcpConnections(queryClient, accountId);
      }
    });
    return () => {
      active = false;
      clearTimeout(chatWakeTimer);
      pendingChatReads.clear();
      unsubscribe();
      // Hint-backed reads never go stale on their own; without hints they must refetch on return.
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.project(projectId),
        refetchType: "none",
      });
    };
  }, [projectId, queryClient, transport, accountId, pendingCreation]);
}
