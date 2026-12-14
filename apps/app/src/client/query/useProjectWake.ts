import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useAccountId } from "@/client/account/account-context";
import { getNoteChapterLink } from "@/client/api/note-links-api";
import { useOptionalThreadTransport } from "@/client/providers/TransportProvider";
import { singleFlight } from "@/lib/single-flight";
import { bumpLinkResolutionEpoch } from "./link-resolution-epoch";
import { projectQueryKeys } from "./project-query-keys";
import { threadSetupQueryKeys } from "./thread-query-keys";
import { hasPendingAgentWrite, invalidateAgentReads } from "./useAgentFiles";
import { invalidateMcpConnections } from "./useMcpConnections";
import { refreshDraftReads } from "./useOwnerDrafts";
import { patchNoteChapterLinkInCache } from "./useProjectNoteLinks";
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
          refreshNotes();
          refreshAgents();
          void invalidateMcpConnections(queryClient, accountId);
        }
      } else if (hint.type === "draft-hint") {
        refreshDrafts(hint.draft);
      } else if (hint.type === "chat-uploads-hint") {
        refreshSources();
      } else if (hint.type === "comments-hint") {
        refreshComments();
      } else if (hint.type === "notes-hint") {
        if (hint.note) refreshNoteChapterLink({ noteId: hint.note, draftId: hint.draft });
        else refreshNotes();
      } else if (hint.type === "agent-files-hint") {
        if (!hasPendingAgentWrite(projectId)) refreshAgents();
      } else if (hint.type === "mcp-connections-hint") {
        void invalidateMcpConnections(queryClient, accountId);
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [projectId, queryClient, transport, accountId]);
}
