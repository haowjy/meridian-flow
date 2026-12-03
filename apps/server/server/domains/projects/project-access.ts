import type { Project, SpaceRole } from "@meridian/contracts/projects";
import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { createError } from "nitro/h3";
import { throwHttpInterrupt } from "../../shared/interrupt-boundary.js";
import type { ProjectRepository } from "./ports/project-repository.js";
import { hasSpaceRole } from "./space-role.js";

export type RequireProjectOwnerOptions = { includeSoftDeleted?: boolean };
type Access = { projects: Pick<ProjectRepository, "findForMember"> };

export async function getSpaceRole(repos: Access, spaceId: string, userId: UserId) {
  return (await repos.projects.findForMember(spaceId, userId))?.role ?? null;
}

export async function requireSpaceRole(
  repos: Access,
  spaceId: string,
  userId: UserId,
  minimum: SpaceRole,
): Promise<Project & { role: SpaceRole }> {
  const project = await repos.projects.findForMember(spaceId, userId);
  if (project) {
    if (!hasSpaceRole(project.role, minimum))
      throw createError({ statusCode: 403, message: "Insufficient Space role" });
    return project;
  }

  if ((await repos.projects.findForMember(spaceId, userId, true))?.deletedAt) {
    throwHttpInterrupt(
      {
        code: "project_deleted",
        message: "Project not found",
        retryable: false,
        source: "system",
        details: { authenticatedUserId: userId },
      },
      404,
    );
  }
  throw createError({ statusCode: 404, message: "Project not found" });
}

export async function requireProjectOwner(
  repos: Access,
  spaceId: ProjectId | string,
  userId: UserId,
  options?: RequireProjectOwnerOptions,
): Promise<Project> {
  if (options?.includeSoftDeleted) {
    const project = await repos.projects.findForMember(spaceId, userId, true);
    if (project?.role === "owner") return project;
    throw createError({ statusCode: 404, message: "Project not found" });
  }
  return requireSpaceRole(repos, spaceId, userId, "owner");
}
