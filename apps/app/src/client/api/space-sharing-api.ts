import type {
  SpaceInviteSummary,
  SpaceMemberSummary,
  SpaceRole,
} from "@meridian/contracts/projects";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { deleteRequest, getJson, patchJson, postJson } from "./http-client";

export type SpaceInviteRole = Exclude<SpaceRole, "owner">;

type RequestOptions = {
  signal?: AbortSignal;
};

export type CreateSpaceInviteInput = {
  role: SpaceInviteRole;
  invitedEmail?: string | null;
  expiresAt?: string | null;
};

export type CreateSpaceInviteResponse = {
  invite: SpaceInviteSummary;
  token: string;
};

export type AcceptSpaceInviteResponse = {
  spaceId: string;
  role: SpaceRole;
};

export async function listSpaceMembers(
  projectId: string,
  options?: RequestOptions,
): Promise<SpaceMemberSummary[]> {
  const response = await getJson<{ members: SpaceMemberSummary[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/members`,
    { signal: options?.signal },
  );
  return response.members;
}

export function updateSpaceMemberRole(
  projectId: string,
  userId: string,
  role: SpaceInviteRole,
  options?: RequestOptions,
): Promise<{ userId: string; role: SpaceInviteRole }> {
  return patchJson<{ userId: string; role: SpaceInviteRole }>(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { role },
    { signal: options?.signal },
  );
}

export function removeSpaceMember(
  projectId: string,
  userId: string,
  options?: RequestOptions,
): Promise<void> {
  return deleteRequest(
    `/api/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
    { signal: options?.signal },
  );
}

export function transferSpaceOwnership(
  projectId: string,
  userId: string,
  options?: RequestOptions,
): Promise<{ userId: string; role: "owner" }> {
  return postJson<{ userId: string; role: "owner" }>(
    `/api/projects/${encodeURIComponent(projectId)}/transfer-ownership`,
    { userId },
    { signal: options?.signal },
  );
}

export async function listSpaceInvites(
  projectId: string,
  options?: RequestOptions,
): Promise<SpaceInviteSummary[]> {
  const response = await getJson<{ invites: SpaceInviteSummary[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/invites`,
    { signal: options?.signal },
  );
  return response.invites;
}

export function createSpaceInvite(
  projectId: string,
  input: CreateSpaceInviteInput,
  options?: RequestOptions,
): Promise<CreateSpaceInviteResponse> {
  return postJson<CreateSpaceInviteResponse>(
    `/api/projects/${encodeURIComponent(projectId)}/invites`,
    input,
    { signal: options?.signal },
  );
}

export function revokeSpaceInvite(
  projectId: string,
  inviteId: string,
  options?: RequestOptions,
): Promise<void> {
  return deleteRequest(
    `/api/projects/${encodeURIComponent(projectId)}/invites/${encodeURIComponent(inviteId)}`,
    { signal: options?.signal },
  );
}

export function acceptSpaceInvite(
  token: string,
  options?: RequestOptions,
): Promise<AcceptSpaceInviteResponse> {
  return postJson<AcceptSpaceInviteResponse>(
    `/api/invites/${encodeURIComponent(token)}/accept`,
    {},
    { signal: options?.signal },
  );
}

export function setThreadVisibility(
  projectId: string,
  threadId: string,
  visibility: ThreadVisibility,
  options?: RequestOptions,
): Promise<{ threadId: string; visibility: ThreadVisibility }> {
  return patchJson<{ threadId: string; visibility: ThreadVisibility }>(
    `/api/projects/${encodeURIComponent(projectId)}/threads/${encodeURIComponent(threadId)}/visibility`,
    { visibility },
    { signal: options?.signal },
  );
}
