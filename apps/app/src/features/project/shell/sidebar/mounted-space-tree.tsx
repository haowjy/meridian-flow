import type { DraftListScope } from "@meridian/contracts/drafts";
import type { SpaceMountSummary, TreeListRef } from "@meridian/contracts/protocol";
import { useEffect, useMemo } from "react";
import type { TreeViewResult } from "@/client/query/useProjectTree";
import { useMountedTreeView } from "@/client/query/useSpaceMounts";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { usePressCommands, type WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { useShellTreeVersion } from "../../tree-version";
import { useShownDraft } from "../../views";
import { type ChangesScope, ChangesSource } from "./ChangesSource";

const EMPTY_OWNER = { workId: null } as const;

export type MountedSpaceTree = {
  treeState: TreeViewResult;
  treeList: TreeListRef | null;
  draftIds: readonly string[];
  commands: WorkDraftCommands;
  listFilter: { listId: string | null };
};

export function useMountedSpaceTree({
  projectId,
  areaKey,
  mount,
  editable,
  changes,
  listScope,
  onMountedArea,
  enabled = true,
  treeState: providedTreeState,
}: {
  projectId: string;
  areaKey: string;
  mount: SpaceMountSummary | null;
  editable: boolean;
  changes: ChangesScope;
  listScope: DraftListScope | null;
  onMountedArea?: (key: string, area: MoveArea | null) => void;
  enabled?: boolean;
  treeState?: TreeViewResult;
}): MountedSpaceTree {
  const shell = useShellTreeVersion();
  const version = shell?.version ?? LIVE_VERSION;
  const drafting = shell?.showing === "draft";
  const ownTreeState = useMountedTreeView(providedTreeState ? null : mount, {
    enabled: enabled && !providedTreeState,
    version,
  });
  const treeState = providedTreeState ?? ownTreeState;
  const { tree } = treeState;
  const draftIds = useMemo(() => changes.drafts.map((draft) => draft.id), [changes.drafts]);
  const treeList = useMemo<TreeListRef | null>(
    () => (mount ? { kind: "project", projectId: mount.targetSpaceId } : null),
    [mount?.targetSpaceId],
  );
  const commands = usePressCommands({
    projectId,
    work: changes.work,
    drafts: draftIds,
    surface: "changes",
    listId: listScope?.listId ?? null,
    treeList,
  });
  const listFilter = useMemo(() => ({ listId: listScope?.listId ?? null }), [listScope?.listId]);

  useEffect(() => {
    if (!onMountedArea) return;
    if (!mount || !tree) {
      onMountedArea(areaKey, null);
      return;
    }
    onMountedArea(areaKey, {
      scheme: "space",
      mountAlias: mount.alias,
      name: mount.targetName,
      owner: EMPTY_OWNER,
      tree,
      writable: editable,
      ...(editable && drafting && shell
        ? {
            view: {
              kind: "draft" as const,
              draft: shell.draftId,
            },
          }
        : {}),
    });
    return () => onMountedArea(areaKey, null);
  }, [areaKey, mount, editable, drafting, shell, tree, onMountedArea]);

  return { treeState, treeList, draftIds, commands, listFilter };
}

export function MountedSpaceChanges({
  projectId,
  chatThreadId,
  changes,
  listScope,
  mounted,
  canApply,
  activeDocumentId,
  onPicked,
  nested = false,
  className,
}: {
  projectId: string;
  chatThreadId: string | null;
  changes: ChangesScope;
  listScope: DraftListScope | null;
  mounted: Pick<MountedSpaceTree, "draftIds" | "commands" | "listFilter" | "treeList">;
  canApply: boolean;
  activeDocumentId: string | null;
  onPicked?: () => void;
  nested?: boolean;
  className?: string;
}) {
  const shownDraft = useShownDraft(projectId, chatThreadId);
  return (
    <ChangesSource
      key={mounted.draftIds.join()}
      projectId={projectId}
      scope={changes}
      controller={mounted.commands}
      listFilter={mounted.listFilter}
      treeList={mounted.treeList}
      canApply={canApply && (listScope?.canApply ?? false)}
      canDiscard={listScope?.canDiscard ?? false}
      nested={nested}
      isOpen={(file) =>
        file.documentId === activeDocumentId &&
        shownDraft(file.documentId)?.draftId === file.item.draftId
      }
      onPicked={onPicked}
      className={className}
    />
  );
}
