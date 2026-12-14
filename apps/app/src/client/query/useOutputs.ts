import type {
  CreateOutputInput,
  CreateOutputTokenInput,
  OutputCommentStatus,
  OutputCommentSummary,
  OutputTargetSummary,
  OutputTokenSummary,
  SpaceSnapshotSummary,
  UpdateOutputInput,
} from "@meridian/contracts/outputs";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createOutput,
  createOutputToken,
  listOutputComments,
  listOutputSnapshots,
  listOutputs,
  listOutputTokens,
  publishOutput,
  revokeOutput,
  revokeOutputToken,
  updateOutput,
  updateOutputComment,
} from "@/client/api/outputs-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

const EMPTY_OUTPUTS: readonly OutputTargetSummary[] = [];
const EMPTY_SNAPSHOTS: readonly SpaceSnapshotSummary[] = [];
const EMPTY_TOKENS: readonly OutputTokenSummary[] = [];
const EMPTY_COMMENTS: readonly OutputCommentSummary[] = [];

export function useOutputs(projectId: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    queryKey: projectQueryKeys.outputs(projectId),
    queryFn: ({ signal }) => listOutputs(projectId, { signal }),
    enabled: projectReadEnabled(Boolean(projectId) && (options?.enabled ?? true)),
  });
  return {
    outputs: query.data ?? EMPTY_OUTPUTS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useOutputSnapshots(
  projectId: string,
  outputId: string | null,
  options?: { enabled?: boolean },
) {
  const query = useQuery({
    queryKey: projectQueryKeys.outputSnapshots(projectId, outputId ?? ""),
    queryFn: ({ signal }) => listOutputSnapshots(projectId, outputId ?? "", { signal }),
    enabled: projectReadEnabled(Boolean(projectId && outputId) && (options?.enabled ?? true)),
  });
  return {
    snapshots: query.data ?? EMPTY_SNAPSHOTS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useOutputTokens(
  projectId: string,
  outputId: string | null,
  options?: { enabled?: boolean },
) {
  const query = useQuery({
    queryKey: projectQueryKeys.outputTokens(projectId, outputId ?? ""),
    queryFn: ({ signal }) => listOutputTokens(projectId, outputId ?? "", { signal }),
    enabled: projectReadEnabled(Boolean(projectId && outputId) && (options?.enabled ?? true)),
  });
  return {
    tokens: query.data ?? EMPTY_TOKENS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useOutputComments(
  projectId: string,
  outputId: string | null,
  options?: { enabled?: boolean },
) {
  const query = useQuery({
    queryKey: projectQueryKeys.outputComments(projectId, outputId ?? ""),
    queryFn: ({ signal }) => listOutputComments(projectId, outputId ?? "", { signal }),
    enabled: projectReadEnabled(Boolean(projectId && outputId) && (options?.enabled ?? true)),
    staleTime: 15_000,
  });
  return {
    comments: query.data ?? EMPTY_COMMENTS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useCreateOutput(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOutputInput) => createOutput(projectId, input),
    onSuccess: (created) => {
      queryClient.setQueryData<OutputTargetSummary[]>(
        projectQueryKeys.outputs(projectId),
        (prev) => (prev ? [created, ...prev] : [created]),
      );
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.outputs(projectId) });
    },
  });
}

export function useUpdateOutput(projectId: string, outputId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateOutputInput) => updateOutput(projectId, outputId, input),
    onSuccess: (updated) => {
      queryClient.setQueryData<OutputTargetSummary[]>(projectQueryKeys.outputs(projectId), (prev) =>
        prev?.map((item) => (item.id === updated.id ? updated : item)),
      );
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.outputs(projectId) });
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.outputTokens(projectId, outputId),
      });
    },
  });
}

export function useRevokeOutput(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (outputId: string) => revokeOutput(projectId, outputId),
    onSuccess: (_data, outputId) => {
      queryClient.setQueryData<OutputTargetSummary[]>(projectQueryKeys.outputs(projectId), (prev) =>
        prev?.filter((item) => item.id !== outputId),
      );
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.outputs(projectId) });
    },
  });
}

export function usePublishOutput(projectId: string, outputId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => publishOutput(projectId, outputId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.outputs(projectId) });
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.outputSnapshots(projectId, outputId),
      });
    },
  });
}

export function useCreateOutputToken(projectId: string, outputId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateOutputTokenInput) => createOutputToken(projectId, outputId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.outputTokens(projectId, outputId),
      });
    },
  });
}

export function useRevokeOutputToken(projectId: string, outputId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (tokenId: string) => revokeOutputToken(projectId, outputId, tokenId),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.outputTokens(projectId, outputId),
      });
    },
  });
}

export function useUpdateOutputComment(projectId: string, outputId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ commentId, status }: { commentId: string; status: OutputCommentStatus }) =>
      updateOutputComment(projectId, outputId, commentId, status),
    onSuccess: (updated) => {
      queryClient.setQueryData<OutputCommentSummary[]>(
        projectQueryKeys.outputComments(projectId, outputId),
        (prev) => prev?.map((item) => (item.id === updated.id ? updated : item)),
      );
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.outputComments(projectId, outputId),
      });
    },
  });
}
