import type {
  ContextOwner,
  ProjectContextTreeScheme,
  TreeListRef,
} from "@meridian/contracts/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { buildTreeView, type TreeFile, type TreeView } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import { useProjectThreads } from "./useProjectThreads";
import { treeRootId, useTreeList } from "./useProjectTree";
import { useWorks } from "./useWorks";

export type TreeMount = { id: string; scheme: ProjectContextTreeScheme; list: TreeListRef };

export function ownerOfSource({ list }: TreeMount): ContextOwner {
  if (list.kind === "work-scratch") return { workId: list.workId };
  if (list.kind === "lineage-scratch") return { rootThreadId: list.rootThreadId };
  return {};
}

export type DocumentPlace = { file: TreeFile; source: TreeMount };

export type ProjectTrees = {
  ready: boolean;
  isComplete: boolean;
  isError: boolean;
  /** True when every source session's live snapshot matches the snapshot this render built from. */
  isCurrent(): boolean;
  isSourceComplete(sourceId: string): boolean;
  sources: readonly TreeMount[];
  tree(sourceId: string): TreeView | null;
  find(documentId: string): DocumentPlace | null;
};

const WAITING: ProjectTrees = {
  ready: false,
  isComplete: false,
  isError: false,
  isCurrent: () => false,
  isSourceComplete: () => false,
  sources: [],
  tree: () => null,
  find: () => null,
};

export function useProjectTrees(
  projectId: string,
  options?: { version?: TreeVersion },
): ProjectTrees {
  const { view } = options?.version ?? LIVE_VERSION;
  const at = useProjectTreesAt(projectId);
  return useMemo(() => at(view), [at, view]);
}

const subscribeNone = () => () => {};
const noRevision = () => 0;

export function useProjectTreesAt(projectId: string): (view: TreeVersion["view"]) => ProjectTrees {
  const accountId = useAccountId();
  const registry = useOptionalTreeLists();
  const scratchRevision = useSyncExternalStore(
    registry?.subscribeScratch ?? subscribeNone,
    registry?.scratchRevision ?? noRevision,
    noRevision,
  );
  const project = useTreeList(projectId ? { kind: "project", projectId } : null);
  const account = useTreeList({ kind: "account", userId: accountId });
  const { works, deleted } = useWorks(projectId, { enabled: Boolean(projectId) });
  const { threads } = useProjectThreads(projectId, { enabled: Boolean(projectId) });
  return useMemo(() => {
    const projectTreesIn = (view: TreeVersion["view"]): ProjectTrees => {
      const [projectSession, accountSession] = [project.session, account.session];
      const [projectSnapshot, accountSnapshot] = [project.snapshot, account.snapshot];
      if (!projectSession || !accountSession || !projectSnapshot || !accountSnapshot)
        return WAITING;
      const inProject = { snapshot: projectSnapshot, projection: projectSession.replay(view) };
      const inAccount = { snapshot: accountSnapshot, projection: accountSession.replay() };
      const entries = [
        {
          session: projectSession,
          snapshot: projectSnapshot,
          replayView: view as TreeVersion["view"] | undefined,
          projection: inProject.projection,
          scheme: "space" as const,
        },
        {
          session: accountSession,
          snapshot: accountSnapshot,
          replayView: undefined as TreeVersion["view"] | undefined,
          projection: inAccount.projection,
          scheme: "home" as const,
        },
        ...(registry?.scratchSessions() ?? []).flatMap((session) => {
          const list = session.list;
          if (
            list.kind === "work-scratch" &&
            !works?.some((work) => work.id === list.workId) &&
            !deleted.some((work) => work.id === list.workId)
          )
            return [];
          if (
            list.kind === "lineage-scratch" &&
            !threads?.some((thread) => thread.rootThreadId === list.rootThreadId)
          )
            return [];
          const snapshot = session.getSnapshot();
          return [
            {
              session,
              snapshot,
              replayView: undefined as TreeVersion["view"] | undefined,
              projection: session.replay(),
              scheme: "scratch" as const,
            },
          ];
        }),
      ].map(({ session, snapshot, replayView, scheme, projection }) => ({
        session,
        snapshot,
        replayView,
        mount: { list: session.list, scheme, id: treeRootId(session.list) },
        projection,
      }));
      const built = new Map<string, TreeView>();
      const treeOf = ({ mount, projection }: (typeof entries)[number]): TreeView => {
        const held = built.get(mount.id);
        if (held) return held;
        const list = mount.list;
        const workId = list.kind === "work-scratch" && list.workId;
        const handle =
          works?.find((work) => work.id === workId)?.handle ??
          deleted.find((work) => work.id === workId)?.handle;
        const chatRef =
          list.kind === "lineage-scratch"
            ? threads?.find((thread) => thread.id === list.rootThreadId)?.ref
            : undefined;
        const tree = buildTreeView({
          ...mount,
          projection,
          mount: chatRef
            ? { kind: "scratch", owner: { kind: "chat", chatRef } }
            : handle
              ? { kind: "scratch", owner: { kind: "work", workHandle: handle } }
              : { kind: mount.scheme },
        });
        built.set(mount.id, tree);
        return tree;
      };
      return {
        ready: true,
        isComplete: [inProject, inAccount].every(({ snapshot }) => listIsReadable(snapshot.status)),
        isError: [inProject, inAccount].some(({ snapshot }) => snapshot.status === "denied"),
        isCurrent: () =>
          entries.every((entry) => entry.session.replay(entry.replayView) === entry.projection),
        isSourceComplete: (sourceId) => {
          const entry = entries.find((candidate) => candidate.mount.id === sourceId);
          return (
            entry !== undefined &&
            (entry.snapshot.status === "synced" || entry.snapshot.status === "offline")
          );
        },
        sources: entries.map((entry) => entry.mount),
        tree: (sourceId) => {
          const entry = entries.find((candidate) => candidate.mount.id === sourceId);
          return entry ? treeOf(entry) : null;
        },
        find: (documentId) => {
          for (const entry of entries) {
            if (!entry.projection.nodes.has(documentId)) continue;
            const file = treeOf(entry).findDocument(documentId);
            if (file) return { file, source: entry.mount };
          }
          return null;
        },
      };
    };
    const read = new Map<TreeVersion["view"], ProjectTrees>();
    return (view: TreeVersion["view"]) => {
      const held = read.get(view) ?? projectTreesIn(view);
      read.set(view, held);
      return held;
    };
  }, [
    project,
    account,
    registry,
    scratchRevision,
    project.snapshot?.version,
    account.snapshot?.version,
    works,
    deleted,
    threads,
  ]);
}
