import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import { parseThreadRef, type Thread } from "@meridian/contracts/threads";
import type { ThreadRepository, TurnRepository } from "../../threads/index.js";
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
/**
 * An agent reads any chat its writer can see in the chat's Space: their own, or one shared
 * with the Space. It is the chat feed's visibility rule.
 */
export async function resolveReadableThread(input: {
  caller: Thread;
  ref?: string;
  threads: Pick<ThreadRepository, "findLiveByProjectRef">;
}): Promise<ReadableThreadOutcome> {
  const ref = input.ref === undefined || input.ref === "current" ? input.caller.ref : input.ref;
  if (!ref || !parseThreadRef(ref)) return threadReadError("thread_not_found", "Thread not found");
  const target = await input.threads.findLiveByProjectRef(input.caller.projectId, ref);
  if (!target || (target.userId !== input.caller.userId && target.visibility !== "space"))
    return threadReadError("thread_not_found", "Thread not found");
  return { ok: true, target };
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
