import type { TreeListRef } from "@meridian/contracts/protocol";
import { type Work, type WorkLifecycleState, workLifecycleState } from "@meridian/contracts/works";
import { LIVE, pendingRecords } from "@meridian/project-tree";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useAccountId, useDraftCommandOwner } from "@/client/account/account-context";
import { enterScope, followSidebarVersion } from "@/client/project-shell/document-views";
import {
  useTreeVersionChoice,
  writeShownWorkDraft,
  writeTreeVersionChoice,
} from "@/client/project-shell/store";
import type { WorkDraftsState } from "@/client/query/draft-commands";
import { useOwnerDraftLists, useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { useTreeList } from "@/client/query/useProjectTree";
import { useWorks } from "@/client/query/useWorks";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import {
  draftTreeVersion,
  LIVE_VERSION,
  type TreeVersion,
  TreeVersionContext,
} from "@/core/project-tree/tree-version";
import type { TreeView } from "@/core/project-tree/tree-view";
import {
  folderChangeOf,
  type WorkTreeChanges,
  workTreeChanges,
} from "@/features/draft-review/tree-groups";
import { fileChangeTooltip, folderChangeTooltip } from "@/features/draft-review/tree-line";
import { useScopeDraftOwner } from "./use-work-scope";

export type TreeChangeMarks = {
  changed: ReadonlySet<string> | null;
  changeTooltip: ((id: string) => string | null) | undefined;
};

const NO_CHANGE_MARKS: TreeChangeMarks = { changed: null, changeTooltip: undefined };

export function useTreeChangeMarks(tree: TreeView | null, enabled = true): TreeChangeMarks {
  const shell = useShellTreeVersion();
  return useMemo(() => {
    if (!enabled || !shell?.work) return NO_CHANGE_MARKS;
    return {
      changed: changedWithAncestors(tree, shell.changed),
      changeTooltip: (id) => changeTooltip(shell, id),
    };
  }, [enabled, shell, tree]);
}

function changeTooltip(shell: ShellTreeVersion, id: string): string | null {
  const draft = shell.draftOf(id);
  if (draft) return fileChangeTooltip(draft.item, shell.showing);
  const folder = shell.tree ? folderChangeOf(shell.tree, id) : null;
  return folder ? folderChangeTooltip(folder) : null;
}

function changedWithAncestors(
  tree: TreeView | null,
  changed: ReadonlySet<string>,
): ReadonlySet<string> | null {
  if (!tree || changed.size === 0) return null;
  const result = new Set<string>();
  for (const id of changed) {
    const entry = tree.findDocument(id) ?? tree.entry(id);
    if (!entry) continue;
    result.add(id);
    let current = entry.parentId;
    while (current && current !== tree.root.entryId && !result.has(current)) {
      result.add(current);
      current = tree.entry(current)?.parentId ?? null;
    }
  }
  return result.size > 0 ? result : null;
}

export type ShellTreeVersion = {
  version: TreeVersion;
  draftVersion: TreeVersion | null;
  showing: "live" | "draft";
  offered: boolean;
  draftId: string;
  workDrafts: WorkDraftsState | null;
  pick: (draftId: string) => void;
  leave: () => void;
  work: Work | null;
  name: string | null;
  changed: ReadonlySet<string>;
  changeCount: number;
  changeCountReady: boolean;
  draftCounts: ReadonlyMap<string, number>;
  tree: WorkTreeChanges | null;
  draftOf: (documentId: string) => ReviewFileTarget | null;
  show: (next: "live" | "draft") => void;
};

const ShellTreeVersionContext = createContext<ShellTreeVersion | null>(null);

export function useShellTreeVersion(): ShellTreeVersion | null {
  return useContext(ShellTreeVersionContext);
}

export function reviewCount(shell: ShellTreeVersion | null, work: Work | null): number {
  if (!work) return 0;
  const drafts = shell?.work?.id === work.id ? shell.workDrafts?.drafts : null;
  if (shell && drafts)
    return drafts.reduce(
      (sum, draft) =>
        sum +
        (draft.id === shell.draftId && shell.changeCountReady
          ? shell.changeCount
          : (shell.draftCounts.get(draft.id) ??
            draft.pendingDocumentCount + draft.pendingFolderCount)),
      0,
    );
  return shell && shell.draftId === work.draftId && shell.changeCountReady
    ? shell.changeCount
    : work.pendingDocumentCount + work.pendingFolderCount;
}

export function useWorkReviewCount(work: Work | null): number {
  return reviewCount(useShellTreeVersion(), work);
}

export function useDraftTreeVersion(
  draftId: string | null,
  lifecycle: WorkLifecycleState = "active",
): TreeVersion | null {
  return draftId ? draftTreeVersion(draftId, lifecycle) : null;
}

export function useDraftsTreeChanges(
  projectId: string,
  versions: readonly TreeVersion[],
  treeList?: TreeListRef | null,
): ReadonlyMap<string, WorkTreeChanges> {
  const { session, snapshot } = useTreeList(treeList ?? { kind: "project", projectId });
  return useMemo(() => {
    const changes = new Map<string, WorkTreeChanges>();
    if (!session || !snapshot) return changes;
    for (const version of versions) {
      const draft = version.view.draft;
      if (draft === null) continue;
      changes.set(
        draft,
        workTreeChanges({
          live: session.replay(LIVE),
          work: session.replay(version.view),
          pending: snapshot.doc ? pendingRecords(snapshot.doc, draft) : [],
        }),
      );
    }
    return changes;
  }, [versions, session, snapshot]);
}

export function TreeVersionProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const accountId = useAccountId();
  const { draftId, work, workDrafts } = useScopeDraftOwner(projectId);
  const queryClient = useQueryClient();
  const pickedId = work?.id ?? null;
  const drafts = useOwnerDrafts(projectId, draftId);
  const { draftId: listedDraft, fileForDocument } = drafts;
  const { data: rows } = drafts;
  const draftVersion = useDraftTreeVersion(listedDraft, work ? workLifecycleState(work) : "active");
  const versions = useMemo(() => (draftVersion ? [draftVersion] : []), [draftVersion]);
  const tree = useDraftsTreeChanges(projectId, versions).get(listedDraft ?? "") ?? null;
  const commands = useDraftCommandOwner();
  const count = () => (rows?.length ?? 0) + (drafts.folderIds?.length ?? 0);
  const changeCount = useSyncExternalStore(commands.subscribe, count, count);
  const changeCountReady = rows !== null || (draftId !== null && commands.holdsDraft(draftId));
  const draftIdsKey = (workDrafts.drafts ?? []).map((draft) => draft.id).join(",");
  const draftIds = useMemo(() => (draftIdsKey ? draftIdsKey.split(",") : []), [draftIdsKey]);
  const lists = useOwnerDraftLists(projectId, draftIds, draftIds.length > 0);
  const holdRevision = useSyncExternalStore(
    commands.subscribe,
    commands.snapshot,
    commands.snapshot,
  );
  const draftCounts = useMemo(
    () =>
      new Map(
        draftIds.flatMap((id) => {
          if (commands.holdsDraft(id)) return [[id, 0] as const];
          const list = lists.get(id)?.data;
          return list ? [[id, list.items.length + list.folders.length] as const] : [];
        }),
      ),
    [draftIds, lists, commands, holdRevision],
  );
  const changed = useMemo(
    () =>
      new Set([
        ...(rows ?? []).map((row) => row.documentId),
        ...(drafts.folderIds ?? []),
        ...(tree?.folders ?? []),
      ]),
    [rows, drafts.folderIds, tree],
  );
  const offered = listedDraft !== null && (changeCount > 0 || workDrafts.drafts !== null);
  const choice = useTreeVersionChoice(accountId, projectId);
  const showing = offered && choice === "draft" ? "draft" : "live";
  const version = showing === "draft" && draftVersion ? draftVersion : LIVE_VERSION;

  const show = useCallback(
    (next: "live" | "draft") => {
      followSidebarVersion(accountId, projectId, draftId);
      writeTreeVersionChoice(accountId, projectId, next);
    },
    [accountId, projectId, draftId],
  );
  const pick = useCallback(
    (next: string) => {
      if (!pickedId) return;
      if (next === draftId) {
        show("draft");
        return;
      }
      enterScope(queryClient, accountId, projectId, next);
      writeShownWorkDraft(accountId, projectId, { workId: pickedId, draftId: next });
      writeTreeVersionChoice(accountId, projectId, "draft");
    },
    [accountId, projectId, pickedId, queryClient, draftId, show],
  );
  const leave = useCallback(() => {
    writeShownWorkDraft(accountId, projectId, null);
    show("live");
  }, [accountId, projectId, show]);

  const { nameOf } = useWorks(projectId);
  const name = work ? nameOf(work) : null;
  const state = useMemo<ShellTreeVersion>(
    () => ({
      version,
      draftVersion,
      showing,
      offered,
      draftId,
      workDrafts: workDrafts.drafts ? workDrafts : null,
      pick,
      leave,
      work,
      name,
      changed,
      changeCount,
      changeCountReady,
      draftCounts,
      tree,
      draftOf: fileForDocument,
      show,
    }),
    [
      version,
      draftVersion,
      showing,
      offered,
      draftId,
      workDrafts,
      pick,
      leave,
      work,
      name,
      changed,
      changeCount,
      changeCountReady,
      draftCounts,
      tree,
      fileForDocument,
      show,
    ],
  );
  return (
    <ShellTreeVersionContext.Provider value={state}>
      <TreeVersionContext.Provider value={version}>{children}</TreeVersionContext.Provider>
    </ShellTreeVersionContext.Provider>
  );
}
