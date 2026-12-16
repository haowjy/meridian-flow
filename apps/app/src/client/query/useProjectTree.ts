import type { Mount } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme, TreeListRef } from "@meridian/contracts/protocol";
import { loroRoomName, parseLoroRoomName } from "@meridian/contracts/protocol";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { buildTreeView, type TreeView } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListHandle } from "@/core/tree-list/tree-list-registry";
import type { TreeListSession, TreeListSnapshot } from "@/core/tree-list/tree-list-session";
import { useLineage } from "./useLineageTitle";
import { useWorks } from "./useWorks";

export type TreeOwner = {
  [K in "workId" | "rootThreadId" | "rootThreadRef"]?: string | null;
};

export type TreeListState = {
  session: TreeListSession;
  snapshot: TreeListSnapshot;
};

const EMPTY_LISTS: readonly TreeListRef[] = [];
const EMPTY_TREE_LIST_MAP: ReadonlyMap<string, TreeListState> = new Map();

export function useTreeLists(lists: readonly TreeListRef[]): ReadonlyMap<string, TreeListState> {
  const registry = useOptionalTreeLists();
  const roomsKey = useMemo(() => {
    const seen = new Set<string>();
    for (const list of lists) seen.add(loroRoomName({ kind: "tree", list }));
    return [...seen].join("\u0000");
  }, [lists]);
  const [held, setHeld] = useState<ReadonlyMap<string, TreeListHandle>>(() => new Map());
  useEffect(() => {
    if (!registry || !roomsKey) {
      setHeld((current) => (current.size === 0 ? current : new Map()));
      return;
    }
    const acquired = new Map<string, TreeListHandle>();
    for (const room of roomsKey.split("\u0000")) {
      const parsed = parseLoroRoomName(room);
      if (parsed?.kind === "tree") acquired.set(room, registry.acquire(parsed.list));
    }
    setHeld(acquired);
    return () => {
      for (const handle of acquired.values()) handle.release();
    };
  }, [registry, roomsKey]);
  const activeHandles = useMemo(() => {
    if (!roomsKey || held.size === 0) return new Map<string, TreeListHandle>();
    const active = new Map<string, TreeListHandle>();
    for (const room of roomsKey.split("\u0000")) {
      const handle = held.get(room);
      if (handle) active.set(room, handle);
    }
    return active;
  }, [held, roomsKey]);
  const subscribe = useCallback(
    (listener: () => void) => {
      if (activeHandles.size === 0) return () => undefined;
      const unsubscribes = [...activeHandles.values()].map((handle) => handle.subscribe(listener));
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
    [activeHandles],
  );
  const cacheRef = useRef<{
    handles: ReadonlyMap<string, TreeListHandle>;
    value: ReadonlyMap<string, TreeListState>;
  } | null>(null);
  const getSnapshot = useCallback((): ReadonlyMap<string, TreeListState> => {
    if (activeHandles.size === 0) return EMPTY_TREE_LIST_MAP;
    const cached = cacheRef.current;
    if (cached && cached.handles === activeHandles) {
      let same = true;
      let count = 0;
      for (const [room, handle] of activeHandles) {
        const session = handle.session;
        if (!session) {
          if (cached.value.has(room)) {
            same = false;
            break;
          }
          continue;
        }
        count += 1;
        const entry = cached.value.get(room);
        if (!entry || entry.session !== session || entry.snapshot !== session.getSnapshot()) {
          same = false;
          break;
        }
      }
      if (same && count === cached.value.size) return cached.value;
    }
    const next = new Map<string, TreeListState>();
    for (const [room, handle] of activeHandles) {
      const session = handle.session;
      if (session) next.set(room, { session, snapshot: session.getSnapshot() });
    }
    cacheRef.current = { handles: activeHandles, value: next };
    return next;
  }, [activeHandles]);
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY_TREE_LIST_MAP);
}

export function useTreeList(list: TreeListRef | null): {
  session: TreeListSession | null;
  snapshot: TreeListSnapshot | null;
} {
  const room = list ? loroRoomName({ kind: "tree", list }) : null;
  const lists = useMemo(() => {
    const parsed = room ? parseLoroRoomName(room) : null;
    return parsed?.kind === "tree" ? [parsed.list] : EMPTY_LISTS;
  }, [room]);
  const map = useTreeLists(lists);
  const entry = room ? map.get(room) : undefined;
  return useMemo(
    () => ({ session: entry?.session ?? null, snapshot: entry?.snapshot ?? null }),
    [entry?.session, entry?.snapshot],
  );
}

export function scratchListOf(owner: TreeOwner): TreeListRef | null {
  if (owner.rootThreadId) return { kind: "lineage-scratch", rootThreadId: owner.rootThreadId };
  if (owner.workId) return { kind: "work-scratch", workId: owner.workId };
  return null;
}

export type TreeViewResult = {
  readOnly?: boolean;
  tree: TreeView | null;
  isComplete: boolean;
  isError: boolean;
};

export function useProjectTreeViews<S extends ProjectContextTreeScheme>(
  projectId: string,
  schemes: readonly S[],
  options: { enabled?: boolean; version?: TreeVersion } & TreeOwner,
): Record<S, TreeViewResult> {
  const version = options.version ?? LIVE_VERSION;
  const enabled = (options.enabled ?? true) && Boolean(projectId);
  const accountId = useAccountId();
  const wantsScratch = schemes.includes("scratch" as S);
  const scratch = useTreeList(enabled && wantsScratch ? scratchListOf(options) : null);
  const project = useTreeList(
    enabled && schemes.includes("space" as S) ? { kind: "project", projectId } : null,
  );
  const account = useTreeList(
    enabled && schemes.includes("home" as S) ? { kind: "account", userId: accountId } : null,
  );
  const { works, deleted } = useWorks(projectId, {
    enabled: enabled && wantsScratch && !!options.workId,
  });
  const workHandle =
    works?.find((work) => work.id === options.workId)?.handle ??
    deleted.find((work) => work.id === options.workId)?.handle;
  const { rootThreadId, workId } = options;
  const lineage = useLineage(
    enabled && wantsScratch && !options.rootThreadRef ? projectId : null,
    rootThreadId ? { rootThreadId } : null,
  );
  const rootThreadRef = options.rootThreadRef ?? lineage?.rootThreadRef;

  return useMemo(() => {
    const scratchMount: Mount = {
      kind: "scratch",
      owner: rootThreadRef
        ? { kind: "chat", chatRef: rootThreadRef }
        : workId && workHandle
          ? { kind: "work", workHandle }
          : undefined,
    };
    const waitingForLineage = Boolean(rootThreadId && !rootThreadRef);
    const results = {} as Record<S, TreeViewResult>;
    for (const scheme of schemes) {
      const { view } = scheme === "space" ? version : LIVE_VERSION;
      const { session, snapshot } =
        scheme === "home" ? account : scheme === "scratch" ? scratch : project;
      // A bare Scratch URI cannot identify a chat's file while its handle is loading.
      const addressReady = scheme !== "scratch" || !waitingForLineage;
      results[scheme] = {
        readOnly: snapshot?.readOnly,
        tree:
          addressReady && session && snapshot
            ? buildTreeView({
                list: session.list,
                projection: session.replay(view),
                ...(view.draft ? { liveProjection: session.replay(LIVE_VERSION.view) } : {}),
                scheme,
                id: treeRootId(session.list),
                mount: scheme === "scratch" ? scratchMount : { kind: scheme },
              })
            : null,
        isComplete: addressReady && snapshot !== null && listIsReadable(snapshot.status),
        isError: snapshot?.status === "denied",
      };
    }
    return results;
  }, [
    schemes,
    project,
    account,
    scratch,
    version,
    workId,
    workHandle,
    rootThreadId,
    rootThreadRef,
  ]);
}

export const treeRootId = (list: TreeListRef) => loroRoomName({ kind: "tree", list });

export function useProjectTreeView(
  projectId: string,
  scheme: ProjectContextTreeScheme,
  options: { enabled?: boolean; version?: TreeVersion } & TreeOwner,
): TreeViewResult {
  const schemes = useMemo(() => [scheme], [scheme]);
  return useProjectTreeViews(projectId, schemes, options)[scheme];
}

export type Resolved<T> = { kind: "found"; value: T } | { kind: "absent" } | { kind: "waiting" };

export function resolveIn<T>(
  result: TreeViewResult,
  find: (tree: TreeView) => T | null,
): Resolved<T> {
  const found = result.tree ? find(result.tree) : null;
  if (found) return { kind: "found", value: found };
  return result.isComplete ? { kind: "absent" } : { kind: "waiting" };
}
