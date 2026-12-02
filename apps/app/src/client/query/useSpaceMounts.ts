import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type AttachSpaceMountInput,
  attachSpaceMount,
  detachSpaceMount,
  type ExtractToSpaceInput,
  extractToSpace,
  listSpaceMounts,
  type SpaceMountSummary,
  type UpdateSpaceMountInput,
  updateSpaceMount,
} from "@/client/api/space-mounts-api";
import { buildTreeView } from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import { projectQueryKeys } from "./project-query-keys";
import { type TreeViewResult, treeRootId, useTreeList } from "./useProjectTree";

const EMPTY_MOUNTS: readonly SpaceMountSummary[] = [];

const isVisibleMountedPath = ({ path }: { path: string }) =>
  !/^\/\.(?:agents|meridian)(?:\/|$)/.test(path);

export function useMountedTreeView(
  mount: Pick<SpaceMountSummary, "alias" | "targetSpaceId"> | null,
  options?: { enabled?: boolean },
): TreeViewResult {
  const enabled = (options?.enabled ?? true) && mount !== null;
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
    const full = buildTreeView({
      list: session.list,
      projection: session.replay(),
      scheme: "space",
      id: treeRootId(session.list),
      mount: { kind: "mount", alias },
    });
    const tree = {
      ...full,
      children: (id: string) => full.children(id).filter(isVisibleMountedPath),
      files: () => full.files().filter(isVisibleMountedPath),
    };
    return {
      readOnly: snapshot.readOnly,
      tree,
      isComplete: listIsReadable(snapshot.status),
      isError: snapshot.status === "denied",
    };
  }, [session, snapshot, alias]);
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
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
    },
  });
}

export function useUpdateSpaceMount(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, ...input }: UpdateSpaceMountInput & { nodeId: string }) =>
      updateSpaceMount(projectId, nodeId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
    },
  });
}

export function useDetachSpaceMount(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (nodeId: string) => detachSpaceMount(projectId, nodeId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
    },
  });
}

export function useExtractToSpace(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ExtractToSpaceInput) => extractToSpace(projectId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.mounts(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
    },
  });
}
