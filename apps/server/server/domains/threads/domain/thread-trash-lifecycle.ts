import type { ThreadId, UserId, WorkId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { hasSpaceRole } from "../../../shared/space-membership.js";
import type {
  ProjectRepository,
  ProjectWorkAuthorityResolver,
  WorkContextNotices,
  WorkRepository,
} from "../../projects/index.js";
import type { ThreadRepositories } from "../ports/repositories.js";

export class ThreadTrashUnavailableError extends Error {
  constructor(readonly threadId: ThreadId) {
    super("Thread not found");
    this.name = "ThreadTrashUnavailableError";
  }
}

export type ThreadTrashState = "deleted" | "visible";

export interface ThreadTrashTransition {
  thread: Thread;
  changed: boolean;
  keptWith?: { workId: WorkId; name: string };
}

interface TransitionThreadTrashDeps {
  repos: Pick<ThreadRepositories, "threads" | "threadWorks" | "transaction">;
  projects: Pick<ProjectRepository, "findForMember">;
  works: Pick<WorkRepository, "findById" | "findNoWork">;
  workContextNotices: Pick<WorkContextNotices, "threadChanged">;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
  stopThreads(threadIds: readonly ThreadId[]): Promise<void>;
}

export async function transitionThreadTrash(
  deps: TransitionThreadTrashDeps,
  input: { threadId: ThreadId; userId: UserId; target: ThreadTrashState },
): Promise<ThreadTrashTransition> {
  const projectId = await deps.repos.threads.findProjectIdByIdIncludingDeleted(input.threadId);
  if (!projectId) throw new ThreadTrashUnavailableError(input.threadId);
  if (input.target === "visible") {
    const noWork = await deps.works.findNoWork(projectId);
    if (!noWork) throw new Error("No Work is missing for this project");
    return deps.repos.transaction(
      async () => {
        const before = await deps.repos.threads.lockByIdIncludingDeleted(input.threadId);
        if (!before || before.userId !== input.userId) {
          throw new ThreadTrashUnavailableError(input.threadId);
        }
        const project = await deps.projects.findForMember(before.projectId, input.userId, true);
        if (!project || !hasSpaceRole(project.role, "edit")) {
          throw new ThreadTrashUnavailableError(input.threadId);
        }
        if (!before.deletedAt) return { thread: before, changed: false };
        const rootThreadId = before.rootThreadId ?? before.id;
        const primary = await deps.repos.threadWorks.findPrimary(rootThreadId);
        const holder = before.deletedByWorkId ?? primary?.workId;
        const holderWork = holder ? await deps.works.findById(holder) : null;
        if (before.deletedByWorkId || holderWork?.deletedAt) {
          if (holderWork && !before.deletedByWorkId)
            await deps.repos.threads.keepWithDeletedWork(input.threadId, holderWork.id);
          return {
            thread: before,
            changed: false,
            ...(holderWork && { keptWith: { workId: holderWork.id, name: holderWork.name } }),
          };
        }
        const threadPrimary = await deps.repos.threadWorks.findPrimary(input.threadId);
        const availableAuthority = threadPrimary
          ? await deps.workAuthorityResolver.activeById(before.projectId, threadPrimary.workId)
          : null;
        if (!availableAuthority) {
          await deps.repos.threadWorks.rebindPrimaryForRestore(input.threadId, noWork.id);
        }
        const thread = await deps.repos.threads.setTrashState(input.threadId, "visible");
        await deps.workContextNotices.threadChanged(input.threadId);
        return { thread, changed: true };
      },
      { projectId, label: "thread.restore" },
    );
  }
  return deps.repos.transaction(
    async () => {
      const found = await deps.repos.threads.findByIdIncludingDeleted(input.threadId, input.userId);
      if (
        !found ||
        found.userId !== input.userId ||
        !hasSpaceRole(found.project?.role ?? null, "edit")
      )
        throw new ThreadTrashUnavailableError(input.threadId);
      await deps.stopThreads([input.threadId]);
      const before = await deps.repos.threads.lockByIdIncludingDeleted(input.threadId);
      if (!before) throw new ThreadTrashUnavailableError(input.threadId);
      if (before.deletedAt) return { thread: before, changed: false };
      const thread = await deps.repos.threads.setTrashState(input.threadId, "deleted");
      return { thread, changed: true };
    },
    { projectId, label: "thread.trash" },
  );
}
