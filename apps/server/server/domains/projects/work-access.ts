import type { SpaceRole } from "@meridian/contracts/projects";
import type { UserId, WorkId } from "@meridian/contracts/runtime";
import { type Work, workLifecycleState } from "@meridian/contracts/works";
import { createError } from "nitro/h3";
import { canViewWork } from "../../shared/space-visibility.js";
import type { ProjectRepository } from "./ports/project-repository.js";
import type { WorkRepository } from "./ports/work-repository.js";
import { requireSpaceRole } from "./project-access.js";

export async function requireWorkOwner(
  repos: { works: WorkRepository; projects: ProjectRepository },
  workId: WorkId,
  userId: UserId,
  options?: { includeSoftDeleted?: boolean; minimum?: SpaceRole },
): Promise<Work> {
  const work = await repos.works.findById(workId);
  if (!work || (!options?.includeSoftDeleted && workLifecycleState(work) === "deleted")) {
    throw createError({ statusCode: 404, message: "Work not found" });
  }
  const project = await requireSpaceRole(repos, work.projectId, userId, options?.minimum ?? "edit");
  if (!work.isNoWork && !canViewWork(project.role)) {
    throw createError({ statusCode: 404, message: "Work not found" });
  }
  return work;
}
