import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import type { Work } from "@meridian/contracts/works";
import type { WorkRepository, WorkRestoration } from "./ports/work-repository.js";
import { runWorkLifecycleCommand } from "./run-work-lifecycle-command.js";
import type { WorkContextNotices } from "./work-context-notices.js";

type LifecycleDeps = {
  works: WorkRepository;
  workContextNotices: Pick<WorkContextNotices, "workChanged">;
};

type DeleteDeps = {
  works: WorkRepository;
  stopThreads(threadIds: readonly ThreadId[]): Promise<void>;
};

export type DeleteWorkTransition = { before: Work | null; after: Work | null; changed: boolean };

export async function softDeleteWork(
  deps: DeleteDeps,
  workId: WorkId,
  projectId?: ProjectId,
): Promise<DeleteWorkTransition> {
  const { before, after } = await deps.works.softDelete(workId, deps.stopThreads, projectId);
  return { before, after, changed: !!after?.deletedAt && !before?.deletedAt };
}

export async function deleteWorkTransition(
  deps: DeleteDeps,
  workId: WorkId,
  projectId?: ProjectId,
): Promise<DeleteWorkTransition> {
  return runWorkLifecycleCommand(
    (operation) => deps.works.transaction(operation, workId, projectId),
    () => softDeleteWork(deps, workId, projectId),
  );
}

export async function restoreWork(
  deps: LifecycleDeps,
  workId: WorkId,
  projectId?: ProjectId,
): Promise<WorkRestoration> {
  return deps.works.transaction(
    async () => {
      const restoration = await deps.works.restore(workId, projectId);
      if (restoration.changed) {
        await deps.workContextNotices.workChanged(restoration.after.id);
      }
      return restoration;
    },
    workId,
    projectId,
  );
}
