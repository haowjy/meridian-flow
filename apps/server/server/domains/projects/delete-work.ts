import type { ProjectId, ThreadId, WorkId } from "@meridian/contracts/runtime";
import type { Work } from "@meridian/contracts/works";
import type { WorkRepository, WorkRestoration } from "./ports/work-repository.js";

type LifecycleDeps = {
  works: WorkRepository;
};

type DeleteDeps = {
  works: WorkRepository;
  stopThreads(threadIds: readonly ThreadId[]): Promise<void>;
};

export type DeleteWorkTransition = { before: Work | null; after: Work | null; changed: boolean };

export async function softDeleteWork(
  deps: DeleteDeps,
  workId: WorkId,
  projectId: ProjectId,
): Promise<DeleteWorkTransition> {
  const { before, after } = await deps.works.softDelete(workId, projectId, deps.stopThreads);
  return { before, after, changed: !!after?.deletedAt && !before?.deletedAt };
}

export async function restoreWork(
  deps: LifecycleDeps,
  workId: WorkId,
  projectId: ProjectId,
): Promise<WorkRestoration> {
  return deps.works.transaction(() => deps.works.restore(workId, projectId), projectId);
}
