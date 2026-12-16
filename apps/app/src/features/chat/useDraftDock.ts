import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { refreshTurnCards } from "@/client/query/useTurnLiveLineage";
import { draftTreeVersion } from "@/core/project-tree/tree-version";
import { useDraftNotice } from "@/features/draft-review/CommandNotice";
import {
  type ChangeGroup,
  groupByChangedFolder,
  groupsOf,
} from "@/features/draft-review/tree-groups";
import { hasApply } from "@/features/draft-review/tree-line";
import { useBoundWorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useDraftsTreeChanges } from "@/features/project/tree-version";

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
  const here =
    active && owned?.surface.kind === "strip" && owned.surface.threadId === threadId ? owned : null;
  const notice = here;
  const ownerDrafts = useOwnerDrafts(projectId, draftId);
  const listed = ownerDrafts.files ?? [];
  const versions = useMemo(() => (draftId ? [draftTreeVersion(draftId)] : []), [draftId]);
  const tree = useDraftsTreeChanges(projectId, versions).get(draftId ?? "") ?? null;

  const queryClient = useQueryClient();
  const waiting = listed.map((file) => file.item.itemKey).join();
  const seenWaiting = useRef(waiting);
  useEffect(() => {
    if (seenWaiting.current === waiting) return;
    seenWaiting.current = waiting;
    refreshTurnCards(queryClient);
  }, [queryClient, waiting]);

  const files = controller.workEnded
    ? listed.map((file) => ({ ...file, canApply: false, canDiscard: false }))
    : listed;
  const visibleFolders = useMemo(
    () => new Set((ownerDrafts.folders ?? []).map((folder) => folder.id)),
    [ownerDrafts.folders],
  );
  const groups: readonly ChangeGroup<(typeof files)[number]>[] = useMemo(() => {
    if (!tree) return [{ folder: null, files, inner: [] }];
    return groupByChangedFolder(files, {
      ...tree,
      folders: new Set([...tree.folders].filter((id) => visibleFolders.has(id))),
    });
  }, [files, tree, visibleFolders]);

  const applicable = files.filter((file) => file.canApply && hasApply(file.item));
  const discardable = files.some((file) => file.canDiscard);
  const folderCount = groupsOf(groups).filter((group) => group.folder !== null).length;
  const totalCount = files.length + folderCount;
  const hasScopeApply =
    !controller.workEnded && (ownerDrafts.lists?.some((scope) => scope.canApply) ?? false);
  const hasScopeDiscard =
    !controller.workEnded && (ownerDrafts.lists?.some((scope) => scope.canDiscard) ?? false);

  return {
    controller,
    projectId,
    draftId,
    files,
    groups,
    tree,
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
