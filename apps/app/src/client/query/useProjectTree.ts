import type { Mount } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme, TreeListRef } from "@meridian/contracts/protocol";
import { loroRoomName, parseLoroRoomName } from "@meridian/contracts/protocol";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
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

export function useTreeList(list: TreeListRef | null): {
  session: TreeListSession | null;
  snapshot: TreeListSnapshot | null;
} {
  const registry = useOptionalTreeLists();
  const room = list ? loroRoomName({ kind: "tree", list }) : null;
  const [held, setHeld] = useState<TreeListHandle | null>(null);
  useEffect(() => {
    const parsed = room && parseLoroRoomName(room);
    if (!registry || !parsed || parsed.kind !== "tree") return;
    const handle = registry.acquire(parsed.list);
    setHeld(handle);
    return () => handle.release();
  }, [registry, room]);
  const matching = held && loroRoomName({ kind: "tree", list: held.list }) === room ? held : null;
  const subscribe = useCallback(
    (listener: () => void) => matching?.subscribe(listener) ?? (() => undefined),
    [matching],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => matching?.session?.getSnapshot() ?? null,
    () => null,
  );
  const session = matching?.session ?? null;
  return useMemo(() => ({ session, snapshot }), [session, snapshot]);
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
    const results = {} as Record<S, TreeViewResult>;
    for (const scheme of schemes) {
      const { view } = scheme === "space" ? version : LIVE_VERSION;
      const { session, snapshot } =
        scheme === "home" ? account : scheme === "scratch" ? scratch : project;
      results[scheme] = {
        readOnly: snapshot?.readOnly,
        tree:
          session && snapshot
            ? buildTreeView({
                list: session.list,
                projection: session.replay(view),
                ...(view.draft ? { liveProjection: session.replay(LIVE_VERSION.view) } : {}),
                scheme,
                id: treeRootId(session.list),
                mount: scheme === "scratch" ? scratchMount : { kind: scheme },
              })
            : null,
        isComplete: snapshot !== null && listIsReadable(snapshot.status),
        isError: snapshot?.status === "denied",
      };
    }
    return results;
  }, [schemes, project, account, scratch, version, workId, workHandle, rootThreadRef]);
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
