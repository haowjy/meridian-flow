import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { refreshTurnCards } from "@/client/query/useTurnLiveLineage";
import { useDraftNotice } from "@/features/draft-review/CommandNotice";
import { hasApply } from "@/features/draft-review/tree-line";
import { useBoundWorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useSidebarTabs } from "@/features/project/shell/sidebar/sidebar-tabs-store";
import { useShowWorkDraft, useWorkScope } from "@/features/project/use-work-scope";

export type DraftDockModel = ReturnType<typeof useDraftDock>;

export function useDraftDock({
  threadId,
  generating,
  active = true,
}: {
  threadId: string;
  generating: boolean;
  active?: boolean;
}) {
  const controller = useBoundWorkDraftCommands();
  useSyncExternalStore(
    controller.owner.subscribe,
    controller.owner.snapshot,
    controller.owner.snapshot,
  );
  const { projectId, draftId, work } = controller;
  const owned = useDraftNotice(draftId);
  const here =
    active && owned?.surface.kind === "strip" && owned.surface.threadId === threadId ? owned : null;
  const notice = here;
  const ownerDrafts = useOwnerDrafts(projectId, draftId);
  const listed = ownerDrafts.files ?? [];
  const { setWorkId } = useWorkScope(projectId);
  const showWorkDraft = useShowWorkDraft(projectId);

  const queryClient = useQueryClient();
  const waiting = listed.map((file) => file.item.itemKey).join();
  const seenWaiting = useRef(waiting);
  useEffect(() => {
    if (seenWaiting.current === waiting) return;
    seenWaiting.current = waiting;
    refreshTurnCards(queryClient);
  }, [queryClient, waiting]);

  const files = listed;
  const applicable = files.filter((file) => file.canApply && hasApply(file.item));
  const discardable = files.some((file) => file.canDiscard);
  const more = ownerDrafts.folders?.length ?? 0;

  return {
    controller,
    projectId,
    draftId,
    files,
    notice,
    mounted: files.length > 0 || notice !== null,
    more,
    showChanges: () => {
      if (work?.isNoWork) setWorkId(work.id, "draft");
      else if (work) showWorkDraft({ workId: work.id, draftId });
      useSidebarTabs.getState().reveal("space", "changes", work?.id);
    },
    canApply: applicable.length > 0,
    canDiscard: discardable,
    canCommand: files.length > 0 && !generating && !controller.dispositionLocked,
    apply: () => void controller.pressDraft("apply"),
    discard: () => void controller.pressDraft("discard"),
  };
}
