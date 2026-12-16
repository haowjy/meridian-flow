import type { UserId, WorkId } from "@meridian/contracts/runtime";
import type {
  RebindThreadWorkRequest,
  RebindThreadWorkResponse,
  Work,
  WorkBindingState,
} from "@meridian/contracts/works";
import { createError } from "nitro/h3";
import type { WorkRepository } from "../domains/projects/index.js";
import {
  requireThreadOwner,
  type ThreadRepositories,
  type ThreadRepository,
  type ThreadWorksRepository,
} from "../domains/threads/index.js";
import { requireRequestId } from "./request-id.js";

export interface ThreadWorkRebindRouteDeps {
  threads: Pick<ThreadRepository, "findById" | "findByIdIncludingDeleted">;
  threadWorks: Pick<ThreadWorksRepository, "setPlacement">;
  works: Pick<WorkRepository, "findById" | "findNoWork">;
  transaction: ThreadRepositories["transaction"];
}

export function parseRebindThreadWorkRequest(raw: unknown): RebindThreadWorkRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw createError({ statusCode: 400, message: "Request body must be an object" });
  }
  const body = raw as Record<string, unknown>;
  if (body.workId === null) return { workId: null };
  return { workId: requireRequestId(body.workId, "workId") as WorkId };
}

export async function handleRebindThreadWorkRequest(
  deps: ThreadWorkRebindRouteDeps,
  input: {
    threadId: string;
    userId: UserId;
    body: RebindThreadWorkRequest;
  },
): Promise<RebindThreadWorkResponse> {
  const thread = await requireThreadOwner({ threads: deps.threads }, input.threadId, input.userId);
  return deps.transaction(
    async () => {
      const { draftId, previousWorkId, workId } = await deps.threadWorks.setPlacement(
        thread.id,
        thread.projectId,
        input.body,
      );
      const readWork = (id: WorkId | null) =>
        id ? deps.works.findById(id) : deps.works.findNoWork(thread.projectId);
      const [before, after] = await Promise.all([readWork(previousWorkId), readWork(workId)]);
      if (!before || !after) throw new Error("Chat placement is missing its Work");
      return {
        threadId: thread.id,
        draftId,
        before: receiptState(before),
        after: receiptState(after),
        changed: workId !== previousWorkId,
      };
    },
    { projectId: thread.projectId, label: "thread.set_placement" },
  );
}

function receiptState(work: Work): WorkBindingState {
  return {
    workId: work.id,
    name: work.name,
    handle: work.handle,
    goal: work.goal,
    status: work.status,
    archived: work.archivedAt !== null,
  };
}
