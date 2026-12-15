import type { Turn } from "@meridian/contracts/threads";
import { readHeldSurface, type ThreadRepositories } from "../../../threads/index.js";
import type { ToolRegistry } from "../../tools/types.js";
export async function historyReadableAt(
  deps: {
    repos: Pick<ThreadRepositories, "threads" | "turns" | "promptBakes">;
    toolRegistry?: Pick<ToolRegistry, "getRegistration">;
  },
  turn: Turn,
): Promise<boolean> {
  const owner = await deps.repos.threads.findByIdIncludingDeleted(turn.threadId as never);
  if (!owner) throw new Error(`History owner thread not found: ${turn.threadId}`);
  const held = await readHeldSurface(deps.repos, owner, turn);
  return held
    ? Object.hasOwn(held.builtins, "thread_history")
    : deps.toolRegistry?.getRegistration("thread_history") !== undefined;
}
