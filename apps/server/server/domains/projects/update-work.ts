import type { ProjectId, WorkId } from "@meridian/contracts/runtime";
import {
  normalizeWorkMetadata,
  WORK_NAME_REQUIRED_MESSAGE,
  WORK_STATUS_INVALID_MESSAGE,
  type Work,
  workLifecycleState,
} from "@meridian/contracts/works";
import { WorkLifecycleUnavailableError } from "../../shared/work-lifecycle-lock.js";
import {
  type UpdateWorkInput,
  WorkLockedError,
  type WorkRepository,
} from "./ports/work-repository.js";
import type { WorkChangeOrigin, WorkContextNotices } from "./work-context-notices.js";

export type UpdateWorkCommandInput = UpdateWorkInput;
export type WorkTransition = { before: Work; after: Work; changed: boolean };

export class WorkStatusInvalidError extends Error {
  constructor() {
    super(WORK_STATUS_INVALID_MESSAGE);
    this.name = "WorkStatusInvalidError";
  }
}

export class WorkNameRequiredError extends Error {
  constructor() {
    super(WORK_NAME_REQUIRED_MESSAGE);
    this.name = "WorkNameRequiredError";
  }
}

export function normalizeWorkUpdateInput(input: UpdateWorkCommandInput): UpdateWorkCommandInput {
  const normalized = normalizeWorkMetadata(input);
  if (normalized.ok) return normalized.value;
  throw normalized.field === "name" ? new WorkNameRequiredError() : new WorkStatusInvalidError();
}

export async function updateWorkTransition(
  deps: {
    works: WorkRepository;
    workContextNotices: Pick<WorkContextNotices, "workChanged">;
  },
  workId: WorkId,
  input: UpdateWorkCommandInput,
  origin: WorkChangeOrigin = {},
  projectId?: ProjectId,
): Promise<WorkTransition> {
  const normalized = normalizeWorkUpdateInput(input);
  const result = await deps.works.transaction(
    async () => {
      const before = await deps.works.lockById(workId);
      if (!before) throw new WorkLifecycleUnavailableError(workId, "missing");
      const lifecycle = workLifecycleState(before);
      if (lifecycle !== "active") {
        throw new WorkLifecycleUnavailableError(workId, lifecycle, before.handle);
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
      const work = changed ? await deps.works.update(workId, requested) : before;
      const result = {
        before,
        after: work,
        changed,
        contextChanged:
          before.name !== work.name || before.goal !== work.goal || before.status !== work.status,
      };
      if (result.contextChanged) await deps.workContextNotices.workChanged(work.id, origin);
      return result;
    },
    workId,
    projectId,
  );
  return { before: result.before, after: result.after, changed: result.changed };
}

export async function setWorkArchived(
  deps: {
    works: WorkRepository;
    workContextNotices: Pick<WorkContextNotices, "workChanged">;
  },
  workId: WorkId,
  archived: boolean,
  origin: WorkChangeOrigin = {},
  projectId?: ProjectId,
): Promise<WorkTransition> {
  return deps.works.transaction(
    async () => {
      const before = await deps.works.lockById(workId);
      if (!before) throw new WorkLifecycleUnavailableError(workId, "missing");
      if (workLifecycleState(before) === "deleted") {
        throw new WorkLifecycleUnavailableError(workId, "deleted", before.handle);
      }
      const after = archived
        ? await deps.works.archive(workId, before.projectId)
        : await deps.works.unarchive(workId, before.projectId);
      const result = { before, after, changed: before.archivedAt !== after.archivedAt };
      if (result.changed) await deps.workContextNotices.workChanged(after.id, origin);
      return result;
    },
    workId,
    projectId,
  );
}
