import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type {
  SpaceInviteSummary,
  SpaceMemberSummary,
  SpaceRole,
} from "@meridian/contracts/projects";
import type { SpaceMountSummary, ThreadListItem } from "@meridian/contracts/protocol";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  acceptSpaceInvite,
  type CreateSpaceInviteInput,
  createSpaceInvite,
  listSpaceInvites,
  listSpaceMembers,
  removeSpaceMember,
  revokeSpaceInvite,
  type SpaceInviteRole,
  setThreadVisibility,
  transferSpaceOwnership,
  updateSpaceMemberRole,
} from "@/client/api/space-sharing-api";
import { useCommands } from "@/client/commands/driver-context";
import { projectCreationOf } from "./project-commands";
import { removeProjectFromList } from "./project-list-cache";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { threadQueryKeys } from "./thread-query-keys";
import { useProjectListStatus } from "./useProjectList";

const EMPTY_MEMBERS: readonly SpaceMemberSummary[] = [];
const EMPTY_INVITES: readonly SpaceInviteSummary[] = [];

export function canEditSpaceRole(role: SpaceRole | null | undefined): boolean {
  return role === "owner" || role === "edit";
}

export function canCommentSpaceRole(role: SpaceRole | null | undefined): boolean {
  return canEditSpaceRole(role) || role === "comment";
}

export function useSpaceRole(projectId: string) {
  const { projects } = useProjectListStatus();
  const records = useCommands();
  return useMemo(() => {
    const project = projects?.find((entry) => entry.id === projectId) ?? null;
    const creating =
      project === null &&
      records.some((record) => {
        const creation = projectCreationOf(record);
        return creation?.projectId === projectId && creation.code === null;
      });
    const role: SpaceRole | null = project?.role ?? (creating ? "owner" : null);
    return {
      role,
      isLoaded: projects !== null || creating,
      isOwner: role === "owner",
      canEditSpace: canEditSpaceRole(role),
      canCommentSpace: canCommentSpaceRole(role),
    };
  }, [projects, records, projectId]);
}

export function useMountEditable(
  projectId: string,
  mount:
    | (Pick<SpaceMountSummary, "targetSpaceId" | "mode"> & { alias?: string })
    | null
    | undefined,
) {
  const { canEditSpace } = useSpaceRole(projectId);
  const { projects } = useProjectListStatus();
  return useMemo(() => {
    if (mount?.alias === PERSONAL_SPACE_ALIAS) {
      return { editable: true, canEditSpace, canEditTarget: true };
    }
    const targetRole = mount
      ? (projects?.find((entry) => entry.id === mount.targetSpaceId)?.role ?? null)
      : null;
    const canEditTarget = canEditSpaceRole(targetRole);
    const editable = Boolean(mount && canEditSpace && mount.mode === "edit" && canEditTarget);
    return { editable, canEditSpace, canEditTarget };
  }, [canEditSpace, mount, projects]);
}

export function useSpaceMembers(projectId: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    queryKey: projectQueryKeys.members(projectId),
    queryFn: ({ signal }) => listSpaceMembers(projectId, { signal }),
    enabled: projectReadEnabled(Boolean(projectId) && (options?.enabled ?? true)),
  });
  const members = query.data ?? EMPTY_MEMBERS;
  return {
    members,
    memberCount: members.length,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useSpaceInvites(projectId: string, options?: { enabled?: boolean }) {
  const query = useQuery({
    queryKey: projectQueryKeys.invites(projectId),
    queryFn: ({ signal }) => listSpaceInvites(projectId, { signal }),
    enabled: projectReadEnabled(Boolean(projectId) && (options?.enabled ?? true)),
  });
  return {
    invites: query.data ?? EMPTY_INVITES,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useUpdateSpaceMemberRole(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: SpaceInviteRole }) =>
      updateSpaceMemberRole(projectId, userId, role),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.members(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
    },
  });
}

export function useRemoveSpaceMember(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ userId }: { userId: string; isSelf?: boolean }) =>
      removeSpaceMember(projectId, userId),
    onSuccess: (_data, variables) => {
      if (variables.isSelf) {
        removeProjectFromList(queryClient, projectId);
        void queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
      } else {
        void queryClient.invalidateQueries({ queryKey: projectQueryKeys.members(projectId) });
      }
    },
  });
}

export function useTransferSpaceOwnership(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) => transferSpaceOwnership(projectId, userId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.members(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.invites(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.detail(projectId) });
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
    },
  });
}

export function useCreateSpaceInvite(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateSpaceInviteInput) => createSpaceInvite(projectId, input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.invites(projectId) });
    },
  });
}

export function useRevokeSpaceInvite(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (inviteId: string) => revokeSpaceInvite(projectId, inviteId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.invites(projectId) });
    },
  });
}

export function useAcceptSpaceInvite() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => acceptSpaceInvite(token),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: projectQueryKeys.list });
    },
  });
}

export function useSetThreadVisibility(projectId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ threadId, visibility }: { threadId: string; visibility: ThreadVisibility }) =>
      setThreadVisibility(projectId, threadId, visibility),
    onMutate: async ({ threadId, visibility }) => {
      const threadsKey = projectQueryKeys.threads(projectId);
      await queryClient.cancelQueries({ queryKey: threadsKey });
      const previous = queryClient.getQueryData<ThreadListItem[]>(threadsKey);
      if (previous) {
        queryClient.setQueryData<ThreadListItem[]>(
          threadsKey,
          previous.map((thread) => (thread.id === threadId ? { ...thread, visibility } : thread)),
        );
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) {
        queryClient.setQueryData(projectQueryKeys.threads(projectId), context.previous);
      }
    },
    onSettled: (_data, _error, variables) => {
      void queryClient.invalidateQueries({ queryKey: projectQueryKeys.threads(projectId) });
      void queryClient.invalidateQueries({
        queryKey: threadQueryKeys.snapshot(variables.threadId),
      });
    },
  });
}
