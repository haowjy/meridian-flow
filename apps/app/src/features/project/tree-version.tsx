import type { TreeListRef } from "@meridian/contracts/protocol";
import { type Work, type WorkLifecycleState, workLifecycleState } from "@meridian/contracts/works";
import { LIVE, pendingRecords } from "@meridian/project-tree";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { useAccountId, useDraftCommandOwner } from "@/client/account/account-context";
import { enterScope } from "@/client/project-shell/document-views";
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
import { type WorkTreeChanges, workTreeChanges } from "@/features/draft-review/tree-groups";
import { useScopeDraftOwner } from "./use-work-scope";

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

export function reviewCount(shell: ShellTreeVersion | null, work: Work): number {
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

export function useWorkReviewCount(work: Work): number {
  return reviewCount(useShellTreeVersion(), work);
}

export function useDraftTreeVersion(
  draftId: string | null,
  lifecycle: WorkLifecycleState = "active",
): TreeVersion | null {
  return draftId ? draftTreeVersion(draftId, lifecycle) : null;
}

const NO_OWNER = "new-chat";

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
          pending: pendingRecords(snapshot.doc, draft),
        }),
      );
    }
    return changes;
  }, [versions, session, snapshot]);
}

export function TreeVersionProvider({
  projectId,
  chatThreadId,
  newChat,
  children,
}: {
  projectId: string;
  chatThreadId: string | null;
  newChat: boolean;
  children: ReactNode;
}) {
  const accountId = useAccountId();
  const { draftId, work, picked, known, workDrafts, writesLive } = useScopeDraftOwner(
    projectId,
    chatThreadId,
  );
  const queryClient = useQueryClient();
  const ownerKey = known ? draftId || (chatThreadId === null || newChat ? NO_OWNER : "") : "";
  const pickedId = picked?.id ?? null;
  const owner = useRef({ key: ownerKey, work: pickedId, writesLive });
  useLayoutEffect(() => {
    if (!ownerKey || writesLive === null) return;
    const before = owner.current;
    const enters = writesLive ? "live" : "draft";
    if (before.key && before.key !== ownerKey)
      enterScope(
        queryClient,
        accountId,
        projectId,
        ownerKey === NO_OWNER ? null : ownerKey,
        pickedId !== null && before.work === pickedId ? null : enters,
      );
    else if (before.key && before.writesLive !== null && before.writesLive !== writesLive)
      writeTreeVersionChoice(accountId, projectId, enters);
    owner.current = { key: ownerKey, work: pickedId, writesLive };
  }, [queryClient, accountId, projectId, ownerKey, pickedId, writesLive]);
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
    () => new Set([...(rows ?? []).map((row) => row.documentId), ...(tree?.folders ?? [])]),
    [rows, tree],
  );
  const offered = listedDraft !== null && (changeCount > 0 || workDrafts.drafts !== null);
  const choice = useTreeVersionChoice(accountId, projectId);
  const showing = offered && choice === "draft" ? "draft" : "live";
  const version = showing === "draft" && draftVersion ? draftVersion : LIVE_VERSION;

  const show = useCallback(
    (next: "live" | "draft") => writeTreeVersionChoice(accountId, projectId, next),
    [accountId, projectId],
  );
  const pick = useCallback(
    (next: string) => {
      if (!pickedId) return;
      writeShownWorkDraft(accountId, projectId, { workId: pickedId, draftId: next });
      writeTreeVersionChoice(accountId, projectId, "draft");
    },
    [accountId, projectId, pickedId],
  );
  const leave = useCallback(() => {
    writeShownWorkDraft(accountId, projectId, null);
    writeTreeVersionChoice(accountId, projectId, "live");
  }, [accountId, projectId]);

  const { nameOf } = useWorks(projectId);
  const named = work && !work.isNoWork ? work : null;
  const name = named ? nameOf(named) : null;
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
      work: named,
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
      named,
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
