import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type {
  AttachSpaceMountInput,
  ExtractToSpaceRequest,
  PersonalMount,
  ProjectMountsResponse,
  SpaceMountSummary,
  UpdateSpaceMountInput,
} from "@meridian/contracts/protocol";
import {
  hashKey,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useMemo } from "react";
import { useProjectStandings } from "@/client/account/account-context";
import {
  attachSpaceMount,
  detachSpaceMount,
  extractToSpace,
  listSpaceMounts,
  updatePersonalMount,
  updateSpaceMount,
} from "@/client/api/space-mounts-api";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { buildTreeView, type TreeView, withoutSystemPaths } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListSession } from "@/core/tree-list/tree-list-session";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { type TreeViewResult, treeRootId, useTreeList } from "./useProjectTree";
import { refreshWorksSnapshot } from "./works-projection-acquisition";

export function refreshMountDraftQueries(queryClient: QueryClient, projectId: string) {
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.draftsOf(projectId) });
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.workDraftsOf(projectId) });
  void refreshWorksSnapshot(queryClient, projectId).catch(() => undefined);
}

const EMPTY_MOUNTS: readonly SpaceMountSummary[] = [];

export function mountedTreeView(
  session: TreeListSession,
  alias: string,
  view: TreeVersion["view"] = LIVE_VERSION.view,
): TreeView {
  const full = buildTreeView({
    list: session.list,
    projection: session.replay(view),
    ...(view.draft ? { liveProjection: session.replay(LIVE_VERSION.view) } : {}),
    scheme: "space",
    id: treeRootId(session.list),
    mount: { kind: "mount", alias },
  });
  return withoutSystemPaths(full);
}

export function useMountedTreeView(
  mount: Pick<SpaceMountSummary, "alias" | "targetSpaceId"> | null,
  options?: { enabled?: boolean; version?: TreeVersion },
): TreeViewResult {
  const enabled = (options?.enabled ?? true) && mount !== null;
  const version = options?.version ?? LIVE_VERSION;
  const { session, snapshot } = useTreeList(
    enabled && mount ? { kind: "project", projectId: mount.targetSpaceId } : null,
  );
  const alias = mount?.alias ?? null;
  return useMemo<TreeViewResult>(() => {
    if (!session || !snapshot || !alias) {
      return {
        readOnly: snapshot?.readOnly,
        tree: null,
        isComplete: snapshot !== null && listIsReadable(snapshot.status),
        isError: snapshot?.status === "denied",
      };
    }
    return {
      readOnly: snapshot.readOnly,
      tree: mountedTreeView(session, alias, version.view),
      isComplete: listIsReadable(snapshot.status),
      isError: snapshot.status === "denied",
    };
  }, [session, snapshot, alias, version]);
}

export function spaceMountsQueryOptions(projectId: string) {
  return {
    queryKey: projectQueryKeys.mounts(projectId),
    queryFn: ({ signal }: { signal: AbortSignal }) => listSpaceMounts(projectId, { signal }),
    staleTime: 30_000,
  };
}

export function useSpaceMounts(projectId: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    ...spaceMountsQueryOptions(projectId),
    enabled: projectReadEnabled(Boolean(projectId) && (options?.enabled ?? true)),
  });
  const mounts = query.data?.mounts ?? EMPTY_MOUNTS;
  const personal: PersonalMount | undefined = query.data?.personal;
  const resolveMount = useCallback(
    (alias: string | null | undefined): SpaceMountSummary | null => {
      if (!alias) return null;
      if (alias === PERSONAL_SPACE_ALIAS) {
        return personal?.state === "attached" ? personal.mount : null;
      }
      return mounts.find((mount) => mount.alias === alias) ?? null;
    },
    [mounts, personal],
  );
  return {
    mounts,
    personal,
    resolveMount,
    isResolved: query.isSuccess,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useMountsInStandings(projectId: string): void {
  const standings = useProjectStandings();
  const queryClient = useQueryClient();
  useLayoutEffect(() => {
    const release = standings.beginMountSync(projectId);
    const key = projectQueryKeys.mounts(projectId);
    const keyHash = hashKey(key);
    // A failed refetch keeps its data; dropping it would hold every unlisted document waiting.
    const sync = () => {
      const data = queryClient.getQueryData<ProjectMountsResponse>(key);
      if (!data) {
        standings.setMounts(projectId, null);
        return;
      }
      const ids = data.mounts.map((mount) => mount.targetSpaceId);
      if (data.personal.state === "attached") ids.unshift(data.personal.mount.targetSpaceId);
      standings.setMounts(projectId, ids);
    };
    sync();
    // Subscribed to the cache, not read in an effect: standings must hear of a detach before
    // React renders the mount gone, or main stops presenting the document before removal can
    // move it away and is left on "This destination is unavailable."
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.query.queryHash === keyHash) sync();
    });
    return () => {
      unsubscribe();
      release();
    };
  }, [projectId, queryClient, standings]);
}

export function useAttachSpaceMount(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: AttachSpaceMountInput) => attachSpaceMount(projectId, input),
    onSuccess: () => {
      refreshMountDraftQueries(queryClient, projectId);
    },
  });
}

export function useUpdateSpaceMount(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, ...input }: UpdateSpaceMountInput & { nodeId: string }) =>
      updateSpaceMount(projectId, nodeId, input),
    onSuccess: () => {
      refreshMountDraftQueries(queryClient, projectId);
    },
  });
}

export function useDetachSpaceMount(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => detachSpaceMount(projectId, nodeId),
    onSuccess: () => {
      refreshMountDraftQueries(queryClient, projectId);
    },
  });
}

export function useSetPersonalSpaceDetached(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (detached: boolean) => updatePersonalMount(projectId, { detached }),
    onMutate: async (detached) => {
      const key = projectQueryKeys.mounts(projectId);
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ProjectMountsResponse>(key);
      if (previous && previous.personal.state !== "self") {
        queryClient.setQueryData<ProjectMountsResponse>(key, {
          ...previous,
          personal: {
            state: detached ? "detached" : "attached",
            mount: previous.personal.mount,
          },
        });
      }
      return { previous };
    },
    onError: (_error, _detached, context) => {
      if (context?.previous) {
        queryClient.setQueryData(projectQueryKeys.mounts(projectId), context.previous);
      }
    },
    onSettled: () => {
      refreshMountDraftQueries(queryClient, projectId);
    },
  });
}

export function useExtractToSpace(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ExtractToSpaceRequest) => extractToSpace(projectId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
    },
  });
}
