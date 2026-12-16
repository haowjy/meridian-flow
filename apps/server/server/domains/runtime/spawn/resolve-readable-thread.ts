import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import { parseThreadRef, type Thread } from "@meridian/contracts/threads";
import type { OwnerLookup } from "../../context/index.js";
import type { ThreadRepository, TurnRepository } from "../../threads/index.js";
import { sameLineage } from "../../threads/index.js";
import { type TURN_GRAPH, turnGraph } from "../../threads/ports/turn-graph.js";

export type ReadableThreadOutcome =
  | { ok: true; target: Thread }
  | { ok: false; error: MeridianError };
export function threadReadError(
  code: string,
  message: string,
): { ok: false; error: MeridianError } {
  return { ok: false, error: meridianErrorFromSystem(code, message) };
}
export async function resolveReadableThread(input: {
  caller: Thread;
  ref?: string;
  threads: Pick<ThreadRepository, "findLiveByProjectRef">;
  turns: Parameters<typeof areThreadsConnected>[2];
  chatFiles?: OwnerLookup;
}): Promise<ReadableThreadOutcome> {
  const ref = input.ref === undefined || input.ref === "current" ? input.caller.ref : input.ref;
  if (!ref || !parseThreadRef(ref)) return threadReadError("thread_not_found", "Thread not found");
  const target = await input.threads.findLiveByProjectRef(input.caller.projectId, ref);
  if (
    !target ||
    target.userId !== input.caller.userId ||
    target.projectId !== input.caller.projectId
  )
    return threadReadError("thread_not_found", "Thread not found");
  if (!(await areThreadsConnected(input.caller, target, input.turns))) {
    const files = await input.chatFiles?.chat(target.projectId, target.ref ?? ref);
    return threadReadError(
      "thread_not_connected",
      `Thread is not connected to this conversation${
        files ? `. Files: ${files.uploads} and ${files.scratch}.` : ""
      }`,
    );
  }
  return { ok: true, target };
}

export async function areThreadsConnected(
  caller: Thread,
  target: Thread,
  turns: Pick<TurnRepository, typeof TURN_GRAPH>,
): Promise<boolean> {
  if (caller.projectId !== target.projectId || caller.userId !== target.userId) return false;
  if (sameLineage(caller, target)) return true;
  if (caller.originType === "handoff" && caller.originTurnId) {
    const origin = await turnGraph(turns).findById(caller.originTurnId);
    if (origin?.threadId === target.id) return true;
  }
  if (target.originType === "handoff" && target.originTurnId) {
    const origin = await turnGraph(turns).findById(target.originTurnId);
    if (origin?.threadId === caller.id) return true;
  }
  return false;
}

export async function handoffCutoffTurnId(
  caller: Thread,
  target: Thread,
  turns: Pick<TurnRepository, typeof TURN_GRAPH>,
): Promise<string | null> {
  if (caller.originType !== "handoff" || !caller.originTurnId) return null;
  const origin = await turnGraph(turns).findById(caller.originTurnId);
  return origin && origin.threadId === target.id ? origin.id : null;
}
