import { loroRoomName, type TreeListRef } from "@meridian/contracts/protocol";
import { type LandingFault, LIVE, pendingRecords } from "@meridian/project-tree";
import { useMemo, useState } from "react";
import type { OwnerDraftListStatus } from "@/client/query/useOwnerDrafts";
import { useTreeLists } from "@/client/query/useProjectTree";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { draftTreeVersion } from "@/core/project-tree/tree-version";
import { DraftFileRow } from "./DraftFileRow";
import { DraftFolderRow } from "./DraftFolderRow";
import {
  type ChangeGroup,
  flattenChangeGroups,
  groupByChangedFolder,
  groupFiles,
  groupsOf,
  type WorkTreeChanges,
  workTreeChanges,
} from "./tree-groups";
import { hasApply } from "./tree-line";
import type { WorkDraftCommands } from "./usePressCommands";

const EMPTY_TREE_LISTS: readonly TreeListRef[] = [];

export type DraftChangeGroups = {
  groups: readonly ChangeGroup<ReviewFileTarget>[];
  files: readonly ReviewFileTarget[];
  folders: readonly { id: string; name: string; fault: LandingFault | null }[];
  faults: ReadonlyMap<string, LandingFault>;
};

export const EMPTY_DRAFT_CHANGE_GROUPS: DraftChangeGroups = {
  groups: [],
  files: [],
  folders: [],
  faults: new Map(),
};

export function useDraftChangeGroups({
  projectId,
  lists,
  listFilter,
  treeList,
  enabled = true,
}: {
  projectId: string;
  lists: ReadonlyMap<string, OwnerDraftListStatus>;
  listFilter?: { listId: string | null };
  treeList?: TreeListRef | null;
  enabled?: boolean;
}): ReadonlyMap<string, DraftChangeGroups> {
  const treeListRefs = useMemo<readonly TreeListRef[]>(() => {
    if (!enabled) return EMPTY_TREE_LISTS;
    if (listFilter) {
      return listFilter.listId !== null
        ? [treeList ?? { kind: "project", projectId }]
        : EMPTY_TREE_LISTS;
    }
    const refs: TreeListRef[] = [];
    for (const list of lists.values()) {
      const hasFiles = (list.files?.length ?? 0) > 0;
      const hasFolders = (list.folders?.length ?? 0) > 0;
      if (!hasFiles && !hasFolders) continue;
      if (list.lists && list.lists.length > 0) {
        for (const scope of list.lists) {
          const inScope =
            list.files?.some((file) => file.item.listId === scope.listId) ||
            list.folders?.some((folder) => folder.listId === scope.listId);
          if (inScope) refs.push({ kind: "project", projectId: scope.targetSpaceId });
        }
      } else {
        refs.push(treeList ?? { kind: "project", projectId });
      }
    }
    return refs;
  }, [enabled, listFilter, treeList, projectId, lists]);

  const treeStates = useTreeLists(treeListRefs);

  return useMemo(() => {
    const result = new Map<string, DraftChangeGroups>();
    if (!enabled) return result;
    const replayTree = (treeRef: TreeListRef, draftId: string): WorkTreeChanges | null => {
      const state = treeStates.get(loroRoomName({ kind: "tree", list: treeRef }));
      if (!state) return null;
      const version = draftTreeVersion(draftId);
      return workTreeChanges({
        live: state.session.replay(LIVE),
        work: state.session.replay(version.view),
        pending: state.snapshot.doc ? pendingRecords(state.snapshot.doc, draftId) : [],
      });
    };

    for (const [draftId, list] of lists) {
      const allFiles = list.files ?? [];
      const allFolders = list.folders ?? [];
      const groups: ChangeGroup<ReviewFileTarget>[] = [];
      const faults = new Map<string, LandingFault>();

      const addScope = (
        scopeFiles: readonly ReviewFileTarget[],
        scopeFolderIds: ReadonlySet<string>,
        treeRef: TreeListRef,
      ) => {
        if (scopeFiles.length === 0 && scopeFolderIds.size === 0) return;
        const tree = replayTree(treeRef, draftId);
        if (!tree) {
          if (scopeFiles.length > 0)
            groups.push({ folder: null, files: [...scopeFiles], inner: [] });
          return;
        }
        for (const [id, fault] of tree.faults) faults.set(id, fault);
        const visible = new Set([...tree.folders].filter((id) => scopeFolderIds.has(id)));
        groups.push(...groupByChangedFolder(scopeFiles, { ...tree, folders: visible }));
      };

      if (listFilter) {
        if (listFilter.listId !== null) {
          const targetListId = listFilter.listId;
          addScope(
            allFiles.filter((file) => file.item.listId === targetListId),
            new Set(
              allFolders
                .filter((folder) => folder.listId === targetListId)
                .map((folder) => folder.id),
            ),
            treeList ?? { kind: "project", projectId },
          );
        }
      } else if (list.lists && list.lists.length > 0) {
        const coveredLists = new Set<string>();
        for (const scope of list.lists) {
          coveredLists.add(scope.listId);
          addScope(
            allFiles.filter((file) => file.item.listId === scope.listId),
            new Set(
              allFolders
                .filter((folder) => folder.listId === scope.listId)
                .map((folder) => folder.id),
            ),
            { kind: "project", projectId: scope.targetSpaceId },
          );
        }
        const uncategorized = allFiles.filter((file) => !coveredLists.has(file.item.listId));
        if (uncategorized.length > 0)
          groups.push({ folder: null, files: uncategorized, inner: [] });
      } else {
        addScope(
          allFiles,
          new Set(allFolders.map((folder) => folder.id)),
          treeList ?? { kind: "project", projectId },
        );
      }

      result.set(draftId, {
        groups,
        files: groups.flatMap(groupFiles),
        folders: groupsOf(groups).flatMap((group) =>
          group.folder
            ? [{ id: group.folder.id, name: group.folder.name, fault: group.folder.fault }]
            : [],
        ),
        faults,
      });
    }
    return result;
  }, [enabled, lists, listFilter, treeList, projectId, treeStates]);
}

export function DraftChangeList({
  projectId,
  draftId,
  groups,
  faults,
  controller,
  touch,
  className,
  isOpen,
  canApply,
  canDiscard,
  fromSidebar,
  onPicked,
}: {
  projectId: string;
  draftId: string;
  groups: readonly ChangeGroup<ReviewFileTarget>[];
  faults: ReadonlyMap<string, LandingFault>;
  controller: WorkDraftCommands;
  touch: boolean;
  className?: string;
  isOpen?: (file: ReviewFileTarget) => boolean;
  canApply?: boolean;
  canDiscard?: boolean;
  fromSidebar?: boolean;
  onPicked?: () => void;
}) {
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const toggleFolder = (folderId: string) =>
    setFolded((current) => {
      const next = new Set(current);
      if (!next.delete(folderId)) next.add(folderId);
      return next;
    });
  const items = flattenChangeGroups(groups, (id) => folded.has(id));
  if (items.length === 0) return null;

  return (
    <ul className={className}>
      {items.map((item) => {
        if (item.kind === "folder") {
          const folder = item.group.folder;
          if (!folder) return null;
          return (
            <DraftFolderRow
              key={item.key}
              folder={folder}
              depth={item.depth}
              open={!folded.has(folder.id)}
              onToggle={() => toggleFolder(folder.id)}
              files={groupFiles(item.group)}
            />
          );
        }
        const { file } = item;
        return (
          <DraftFileRow
            key={item.key}
            projectId={projectId}
            draftId={draftId}
            file={file}
            depth={item.depth}
            fault={faults.get(file.documentId) ?? null}
            active={isOpen ? isOpen(file) : false}
            canApply={(canApply ?? file.canApply) && hasApply(file.item)}
            canDiscard={canDiscard ?? file.canDiscard}
            controller={controller}
            touch={touch}
            fromSidebar={fromSidebar}
            onPicked={onPicked}
          />
        );
      })}
    </ul>
  );
}
