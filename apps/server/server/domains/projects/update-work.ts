import type { ProjectId, WorkId } from "@meridian/contracts/runtime";
import {
  normalizeWorkMetadata,
  WORK_NAME_REQUIRED_MESSAGE,
  type Work,
  workLifecycleState,
} from "@meridian/contracts/works";
import { WorkLifecycleUnavailableError } from "../../shared/work-lifecycle.js";
import {
  type UpdateWorkInput,
  WorkLockedError,
  type WorkRepository,
} from "./ports/work-repository.js";

export type UpdateWorkCommandInput = UpdateWorkInput;
export type WorkTransition = { before: Work; after: Work; changed: boolean };

export class WorkNameRequiredError extends Error {
  constructor() {
    super(WORK_NAME_REQUIRED_MESSAGE);
    this.name = "WorkNameRequiredError";
  }
}

export function normalizeWorkUpdateInput(input: UpdateWorkCommandInput): UpdateWorkCommandInput {
  const normalized = normalizeWorkMetadata(input);
  if (normalized.ok) return normalized.value;
  throw new WorkNameRequiredError();
}

export async function updateWorkTransition(
  deps: {
    works: WorkRepository;
  },
  workId: WorkId,
  input: UpdateWorkCommandInput,
  projectId: ProjectId,
): Promise<WorkTransition> {
  const normalized = normalizeWorkUpdateInput(input);
  return deps.works.transaction(async () => {
    const before = await deps.works.readForWrite(workId);
    if (!before) throw new WorkLifecycleUnavailableError(workId, "missing");
    if (workLifecycleState(before) === "deleted") {
      throw new WorkLifecycleUnavailableError(workId, "deleted", before.handle, before.deletedAt);
    }
    if (
      before.isNoWork &&
      (normalized.name !== undefined ||
        normalized.goal !== undefined ||
        normalized.status !== undefined)
    ) {
      throw new WorkLockedError();
    }
    const requested = {
      name: normalized.name === undefined ? before.name : normalized.name,
      goal: normalized.goal === undefined ? before.goal : normalized.goal,
      status: normalized.status === undefined ? before.status : normalized.status,
    };
    const changed =
      before.name !== requested.name ||
      before.goal !== requested.goal ||
      before.status !== requested.status;
    const work = changed ? await deps.works.update(workId, requested, before.projectId) : before;
    return { before, after: work, changed };
  }, projectId);
}

export async function setWorkArchived(
  deps: {
    works: WorkRepository;
  },
  workId: WorkId,
  archived: boolean,
  projectId: ProjectId,
): Promise<WorkTransition> {
  return deps.works.transaction(async () => {
    const before = await deps.works.readForWrite(workId);
    if (!before) throw new WorkLifecycleUnavailableError(workId, "missing");
    if (workLifecycleState(before) === "deleted") {
      throw new WorkLifecycleUnavailableError(workId, "deleted", before.handle, before.deletedAt);
    }
    const after = archived
      ? await deps.works.archive(workId, before.projectId)
      : await deps.works.unarchive(workId, before.projectId);
    return { before, after, changed: before.archivedAt !== after.archivedAt };
  }, projectId);
}
