import type {
  AttachSpaceMountInput,
  ExtractToSpaceRequest,
  SpaceMountSummary,
  UpdateSpaceMountInput,
} from "@meridian/contracts/protocol";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  attachSpaceMount,
  detachSpaceMount,
  extractToSpace,
  listSpaceMounts,
  updateSpaceMount,
} from "@/client/api/space-mounts-api";
import { LIVE_VERSION, type TreeVersion } from "@/core/project-tree/tree-version";
import { buildTreeView, withoutSystemPaths } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import { projectQueryKeys } from "./project-query-keys";
import { type TreeViewResult, treeRootId, useTreeList } from "./useProjectTree";
import { refreshWorksSnapshot } from "./works-projection-acquisition";

export function refreshMountDraftQueries(queryClient: QueryClient, projectId: string) {
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.draftsOf(projectId) });
  void queryClient.invalidateQueries({ queryKey: projectQueryKeys.workDraftsOf(projectId) });
  void refreshWorksSnapshot(queryClient, projectId).catch(() => undefined);
}

const EMPTY_MOUNTS: readonly SpaceMountSummary[] = [];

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
    const { view } = version;
    const full = buildTreeView({
      list: session.list,
      projection: session.replay(view),
      ...(view.draft ? { liveProjection: session.replay(LIVE_VERSION.view) } : {}),
      scheme: "space",
      id: treeRootId(session.list),
      mount: { kind: "mount", alias },
    });
    return {
      readOnly: snapshot.readOnly,
      tree: withoutSystemPaths(full),
      isComplete: listIsReadable(snapshot.status),
      isError: snapshot.status === "denied",
    };
  }, [session, snapshot, alias, version]);
}

export function useSpaceMounts(projectId: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    queryKey: projectQueryKeys.mounts(projectId),
    queryFn: ({ signal }) => listSpaceMounts(projectId, { signal }),
    enabled: Boolean(projectId) && (options?.enabled ?? true),
    staleTime: 30_000,
  });
  return {
    mounts: query.data ?? EMPTY_MOUNTS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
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
