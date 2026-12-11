import type {
  ContextOwner,
  ProjectContextTreeScheme,
  TreeListRef,
} from "@meridian/contracts/protocol";
import type { TreeProjection } from "@meridian/project-tree";
import { useEffect, useMemo, useReducer, useRef, useSyncExternalStore } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import {
  buildTreeView,
  type TreeFile,
  type TreeView,
  withoutSystemPaths,
} from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListHandle } from "@/core/tree-list/tree-list-registry";
import { useProjectThreads } from "./useProjectThreads";
import { treeRootId, useTreeList } from "./useProjectTree";
import { useSpaceMounts } from "./useSpaceMounts";
import { useWorks } from "./useWorks";

export type TreeMount = {
  id: string;
  scheme: ProjectContextTreeScheme;
  list: TreeListRef;
  mount?: { alias: string; targetSpaceId: string; targetName: string };
};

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
  sourceStatus(sourceId: string): "loading" | "ready" | "error";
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
  sourceStatus: () => "loading",
  sources: [],
  tree: () => null,
  find: () => null,
};

const mountedTreeCache = new WeakMap<TreeProjection, Map<string, TreeView>>();

export function useProjectTrees(
  projectId: string,
  options?: { version?: TreeVersion; includeMounts?: boolean },
): ProjectTrees {
  const { view } = options?.version ?? LIVE_VERSION;
  const at = useProjectTreesAt(projectId, { includeMounts: options?.includeMounts });
  return useMemo(() => at(view), [at, view]);
}

const subscribeNone = () => () => {};
const noRevision = () => 0;

export function useProjectTreesAt(
  projectId: string,
  options?: { includeMounts?: boolean },
): (view: TreeVersion["view"]) => ProjectTrees {
  const includeMounts = options?.includeMounts ?? false;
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
  const { mounts, personalMount } = useSpaceMounts(projectId, {
    enabled: Boolean(projectId) && includeMounts,
  });
  const allMounts = useMemo(
    () => (includeMounts ? [...(personalMount ? [personalMount] : []), ...mounts] : []),
    [includeMounts, personalMount, mounts],
  );
  const mountsKey = allMounts.map((mount) => `${mount.alias}:${mount.targetSpaceId}`).join("|");
  const mountHandlesRef = useRef<Map<string, TreeListHandle>>(new Map());
  const [mountRevision, bumpMount] = useReducer((value: number) => value + 1, 0);

  useEffect(() => {
    if (!registry || !includeMounts || allMounts.length === 0) {
      if (mountHandlesRef.current.size > 0) {
        mountHandlesRef.current = new Map();
        bumpMount();
      }
      return;
    }
    const acquired = new Map<string, TreeListHandle>();
    const unsubscribes: Array<() => void> = [];
    for (const mount of allMounts) {
      if (acquired.has(mount.targetSpaceId)) continue;
      const handle = registry.acquire({ kind: "project", projectId: mount.targetSpaceId });
      acquired.set(mount.targetSpaceId, handle);
      unsubscribes.push(handle.session.subscribe(bumpMount));
    }
    mountHandlesRef.current = acquired;
    bumpMount();
    return () => {
      for (const unsubscribe of unsubscribes) unsubscribe();
      for (const handle of acquired.values()) handle.release();
      if (mountHandlesRef.current === acquired) mountHandlesRef.current = new Map();
    };
    // `mountsKey` captures the exact set of mount aliases and targetSpaceIds.
  }, [registry, includeMounts, mountsKey]);

  return useMemo(() => {
    void mountRevision;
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
          mountMeta: undefined as TreeMount["mount"],
        },
        {
          session: accountSession,
          snapshot: accountSnapshot,
          replayView: undefined as TreeVersion["view"] | undefined,
          projection: inAccount.projection,
          scheme: "home" as const,
          mountMeta: undefined as TreeMount["mount"],
        },
        ...allMounts.flatMap((mount) => {
          const handle = mountHandlesRef.current.get(mount.targetSpaceId);
          const snapshot = handle?.session.getSnapshot() ?? null;
          if (!handle || !snapshot) return [];
          return [
            {
              session: handle.session,
              snapshot,
              replayView: undefined as TreeVersion["view"] | undefined,
              projection: handle.session.replay(),
              scheme: "space" as const,
              mountMeta: {
                alias: mount.alias,
                targetSpaceId: mount.targetSpaceId,
                targetName: mount.targetName,
              },
            },
          ];
        }),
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
              mountMeta: undefined as TreeMount["mount"],
            },
          ];
        }),
      ].map(({ session, snapshot, replayView, scheme, projection, mountMeta }) => ({
        session,
        snapshot,
        replayView,
        mount: {
          list: session.list,
          scheme,
          id: treeRootId(session.list),
          ...(mountMeta ? { mount: mountMeta } : {}),
        },
        projection,
      }));
      const built = new Map<string, TreeView>();
      const treeOf = ({ mount, projection }: (typeof entries)[number]): TreeView => {
        const held = built.get(mount.id);
        if (held) return held;
        if (mount.mount) {
          let byAlias = mountedTreeCache.get(projection);
          if (!byAlias) {
            byAlias = new Map();
            mountedTreeCache.set(projection, byAlias);
          }
          let tree = byAlias.get(mount.mount.alias);
          if (!tree) {
            tree = withoutSystemPaths(
              buildTreeView({
                ...mount,
                projection,
                mount: { kind: "mount", alias: mount.mount.alias },
              }),
            );
            byAlias.set(mount.mount.alias, tree);
          }
          built.set(mount.id, tree);
          return tree;
        }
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
      const isComplete = [inProject, inAccount].every(({ snapshot }) =>
        listIsReadable(snapshot.status),
      );
      const isError = [inProject, inAccount].some(({ snapshot }) => snapshot.status === "denied");
      return {
        ready: true,
        isComplete,
        isError,
        isCurrent: () =>
          entries.every((entry) => entry.session.replay(entry.replayView) === entry.projection),
        isSourceComplete: (sourceId) => {
          const entry = entries.find((candidate) => candidate.mount.id === sourceId);
          return (
            entry !== undefined &&
            (entry.snapshot.status === "synced" || entry.snapshot.status === "offline")
          );
        },
        sourceStatus: (sourceId) => {
          const entry = entries.find((candidate) => candidate.mount.id === sourceId);
          if (entry) {
            return entry.snapshot.status === "denied"
              ? "error"
              : listIsReadable(entry.snapshot.status)
                ? "ready"
                : "loading";
          }
          return isError ? "error" : isComplete ? "ready" : "loading";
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
    allMounts,
    mountRevision,
  ]);
}
