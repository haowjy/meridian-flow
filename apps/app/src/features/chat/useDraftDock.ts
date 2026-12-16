import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useDraftLists } from "@/client/query/useOwnerDrafts";
import { refreshTurnCards } from "@/client/query/useTurnLiveLineage";
import { useDraftNotice } from "@/features/draft-review/CommandNotice";
import {
  EMPTY_DRAFT_CHANGE_GROUPS,
  useDraftChangeGroups,
} from "@/features/draft-review/DraftChangeList";
import { hasApply } from "@/features/draft-review/tree-line";
import { useBoundWorkDraftCommands } from "@/features/draft-review/usePressCommands";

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
  const { projectId, draftId } = controller;
  const owned = useDraftNotice(draftId);
  const notice =
    active && owned?.surface.kind === "strip" && owned.surface.threadId === threadId ? owned : null;
  const draftIds = useMemo(() => (draftId ? [draftId] : []), [draftId]);
  const draftLists = useDraftLists(projectId, draftIds);
  const ownerDrafts = draftId ? draftLists.get(draftId) : undefined;
  const changeGroups = useDraftChangeGroups({ projectId, lists: draftLists });
  const { groups, files, folders, faults } =
    (draftId ? changeGroups.get(draftId) : undefined) ?? EMPTY_DRAFT_CHANGE_GROUPS;

  const queryClient = useQueryClient();
  const waiting = (ownerDrafts?.files ?? []).map((file) => file.item.itemKey).join();
  const seenWaiting = useRef(waiting);
  useEffect(() => {
    if (seenWaiting.current === waiting) return;
    seenWaiting.current = waiting;
    refreshTurnCards(queryClient);
  }, [queryClient, waiting]);

  const applicable = files.filter((file) => file.canApply && hasApply(file.item));
  const discardable = files.some((file) => file.canDiscard);
  const folderCount = folders.length;
  const totalCount = files.length + folderCount;
  const hasScopeApply = ownerDrafts?.lists?.some((scope) => scope.canApply) ?? false;
  const hasScopeDiscard = ownerDrafts?.lists?.some((scope) => scope.canDiscard) ?? false;

  return {
    controller,
    projectId,
    draftId,
    files,
    groups,
    faults,
    notice,
    mounted: totalCount > 0 || notice !== null,
    folderCount,
    totalCount,
    canApply: applicable.length > 0 || (folderCount > 0 && hasScopeApply),
    canDiscard: discardable || (folderCount > 0 && hasScopeDiscard),
    canCommand: totalCount > 0 && !generating && !controller.dispositionLocked,
    apply: () => void controller.pressDraft("apply"),
    discard: () => void controller.pressDraft("discard"),
  };
}
