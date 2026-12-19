import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { normalizeThreadRef } from "@meridian/contracts/threads";
import type { ThreadRepository } from "../../threads/index.js";
import { isInSubtree } from "../../threads/index.js";

/** `inSubtree` decides whether a foreground message can wait on the target. */
export type ThreadMessageTargetOutcome =
  | { ok: true; target: Thread; inSubtree: boolean }
  | { ok: false; error: MeridianError };

function notFound(): ThreadMessageTargetOutcome {
  return {
    ok: false,
    error: meridianErrorFromSystem("thread_message_target_not_found", "Thread not found"),
  };
}

export async function authorizeThreadMessage(input: {
  callerThread: Thread;
  targetRef: string;
  threads: Pick<ThreadRepository, "findReadableByRef" | "findById">;
}): Promise<ThreadMessageTargetOutcome> {
  const targetRef = normalizeThreadRef(input.targetRef);
  if (targetRef === null) return notFound();
  const target = await input.threads.findReadableByRef(
    { projectId: input.callerThread.projectId, userId: input.callerThread.userId },
    targetRef,
  );
  if (!target) return notFound();
  if (target.userId !== input.callerThread.userId) return notFound();
  return {
    ok: true,
    target,
    inSubtree: await isInCallerSubtree(input.callerThread.id as ThreadId, target, input.threads),
  };
}

async function isInCallerSubtree(
  callerThreadId: ThreadId,
  target: Thread,
  threads: Pick<ThreadRepository, "findById">,
): Promise<boolean> {
  const cache = new Map<ThreadId, Thread>();
  cache.set(target.id as ThreadId, target);
  let currentId = target.parentThreadId as ThreadId | null;
  while (currentId !== null && !cache.has(currentId)) {
    const ancestor = await threads.findById(currentId);
    if (!ancestor) break;
    cache.set(currentId, ancestor);
    currentId = ancestor.parentThreadId as ThreadId | null;
  }
  return isInSubtree(callerThreadId, target.id as ThreadId, (id) => cache.get(id) ?? null);
}
