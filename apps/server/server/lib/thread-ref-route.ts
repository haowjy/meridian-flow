import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { parseThreadRef, type Thread } from "@meridian/contracts/threads";
import { createError } from "nitro/h3";
import { type ProjectRepository, requireSpaceRole } from "../domains/projects/index.js";
import type { ThreadRepository } from "../domains/threads/index.js";

export async function handleGetThreadByRef(
  deps: {
    projectRepo: Pick<ProjectRepository, "findForMember">;
    threads: Pick<ThreadRepository, "findReadableByRef">;
  },
  input: { projectId: string; userId: UserId; ref: string },
): Promise<Thread> {
  await requireSpaceRole({ projects: deps.projectRepo }, input.projectId, input.userId, "read");
  const notFound = () =>
    createError({ statusCode: 404, message: `No live thread ${input.ref} in this project` });
  if (!parseThreadRef(input.ref)) throw notFound();
  const thread = await deps.threads.findReadableByRef(
    { projectId: input.projectId as ProjectId, userId: input.userId },
    input.ref,
  );
  if (!thread) throw notFound();
  return thread;
}
