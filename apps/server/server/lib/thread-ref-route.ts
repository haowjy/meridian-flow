import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { parseThreadRef, type Thread } from "@meridian/contracts/threads";
import { createError } from "nitro/h3";
import { type ProjectRepository, requireSpaceRole } from "../domains/projects/index.js";
import type { ThreadRepository } from "../domains/threads/index.js";
import { canViewChat } from "../shared/space-visibility.js";

export async function handleGetThreadByRef(
  deps: {
    projectRepo: Pick<ProjectRepository, "findForMember">;
    threads: Pick<ThreadRepository, "findLiveByProjectRef">;
  },
  input: { projectId: string; userId: UserId; ref: string },
): Promise<Thread> {
  const { role } = await requireSpaceRole(
    { projects: deps.projectRepo },
    input.projectId,
    input.userId,
    "read",
  );
  const notFound = () =>
    createError({ statusCode: 404, message: `No live thread ${input.ref} in this project` });
  if (!parseThreadRef(input.ref)) throw notFound();
  const thread = await deps.threads.findLiveByProjectRef(input.projectId as ProjectId, input.ref);
  if (
    !thread ||
    !canViewChat(
      { role, userId: input.userId },
      { visibility: thread.visibility, createdByUserId: thread.userId, draftId: thread.draftId },
    )
  )
    throw notFound();
  return thread;
}
