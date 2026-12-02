import type {
  ContextSource,
  ProjectContextTreeScheme,
  TreeListRef,
} from "@meridian/contracts/protocol";
import { loroRoomName, parseLoroRoomName } from "@meridian/contracts/protocol";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { buildTreeView, type TreeView } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListHandle } from "@/core/tree-list/tree-list-registry";
import type { TreeListSession, TreeListSnapshot } from "@/core/tree-list/tree-list-session";
import { useAccountContextSources, useProjectContextSources } from "./useContextSources";

export type TreeOwner = {
  [K in "workId" | "rootThreadId"]?: string | null;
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
  const session =
    held && loroRoomName({ kind: "tree", list: held.session.list }) === room ? held.session : null;
  const subscribe = useCallback(
    (listener: () => void) => session?.subscribe(listener) ?? (() => undefined),
    [session],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => session?.getSnapshot() ?? null,
    () => null,
  );
  return useMemo(() => ({ session, snapshot }), [session, snapshot]);
}

export function sourceFor(
  sources: readonly ContextSource[],
  scheme: ProjectContextTreeScheme,
  owner: TreeOwner,
): ContextSource | null {
  const owns = (source: ContextSource): boolean => {
    const by = source.owner;
    if (by.kind === "project" || by.kind === "account") return true;
    if (by.kind === "work")
      return scheme === "scratch" && !owner.rootThreadId && by.workId === owner.workId;
    if (by.kind === "lineage")
      return scheme === "scratch" && by.rootThreadId === owner.rootThreadId;
    return false;
  };
  return sources.find((source) => source.scheme === scheme && owns(source)) ?? null;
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
  const { workId, rootThreadId } = options;
  const version = options.version ?? LIVE_VERSION;
  const enabled = (options.enabled ?? true) && Boolean(projectId);
  const accountId = useAccountId();
  const wantsAccount = schemes.includes("user" as S);
  const wantsProject = schemes.some((scheme) => scheme !== "user" && scheme !== "scratch");
  const wantsScratch = schemes.includes("scratch" as S);
  const scratch = useTreeList(enabled && wantsScratch ? scratchListOf(options) : null);
  const project = useTreeList(enabled && wantsProject ? { kind: "project", projectId } : null);
  const account = useTreeList(
    enabled && wantsAccount ? { kind: "account", userId: accountId } : null,
  );
  const projectSources = useProjectContextSources(
    enabled && (wantsProject || wantsScratch) ? projectId : "",
  );
  const accountSources = useAccountContextSources(enabled && wantsAccount);

  const owner = useMemo(() => ({ workId, rootThreadId }), [workId, rootThreadId]);

  return useMemo(() => {
    const results = {} as Record<S, TreeViewResult>;
    for (const scheme of schemes) {
      const { view } = scheme === "user" || scheme === "scratch" ? LIVE_VERSION : version;
      const list = scheme === "user" ? account : scheme === "scratch" ? scratch : project;
      const sources = scheme === "user" ? accountSources : projectSources;
      const source = sources ? sourceFor(sources, scheme, owner) : null;
      const snapshot = list.snapshot;
      const ready = snapshot !== null && listIsReadable(snapshot.status) && sources !== undefined;
      results[scheme] = {
        readOnly: snapshot?.readOnly,
        tree:
          list.session && snapshot && source
            ? buildTreeView({
                list: list.session.list,
                projection: list.session.replay(view),
                ...(view.draft ? { liveProjection: list.session.replay(LIVE_VERSION.view) } : {}),
                scheme,
                source,
                authority: source.authority,
              })
            : null,
        isComplete: ready,
        isError: snapshot?.status === "denied",
      };
    }
    return results;
  }, [
    schemes,
    account,
    project,
    scratch,
    account.snapshot?.version,
    project.snapshot?.version,
    accountSources,
    projectSources,
    owner,
    version,
  ]);
}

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
