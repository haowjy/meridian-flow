import type { SpaceRole } from "@meridian/contracts/projects";
import type { Thread, ThreadAvailabilityCode } from "@meridian/contracts/threads";
import { hasSpaceRole } from "../../../shared/space-membership.js";
import { canViewChat } from "../../../shared/space-visibility.js";

type ProjectAccess = { role?: SpaceRole | null; deletedAt: string | null };

export function threadAvailabilityCode(
  thread: Pick<Thread, "userId" | "visibility" | "deletedAt" | "draftId"> | null | undefined,
  project: ProjectAccess | null | undefined,
  userId: string,
  mode: "read" | "edit" = "edit",
): ThreadAvailabilityCode | null {
  if (!thread || !project?.role) return "thread_not_found";
  if (
    !canViewChat(
      { role: project.role, userId },
      { visibility: thread.visibility, createdByUserId: thread.userId, draftId: thread.draftId },
    )
  )
    return "thread_not_found";
  if (mode !== "read" && thread.userId !== userId) return "thread_not_found";
  if (thread.deletedAt || project.deletedAt) return "thread_deleted";
  if (!hasSpaceRole(project.role, mode)) return "thread_not_found";
  return null;
}
