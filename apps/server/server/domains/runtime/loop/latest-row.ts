import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { isClosingRow, type Turn } from "@meridian/contracts/threads";
import type { TurnRepository } from "../../threads/index.js";
import { type TURN_GRAPH, turnGraph } from "../../threads/ports/turn-graph.js";

export type LatestRowTurns = Pick<TurnRepository, typeof TURN_GRAPH | "listHandedBackIds">;

async function isHandedBackUserTurn(
  turns: Pick<TurnRepository, "listHandedBackIds">,
  turn: Turn,
  handedBackByThread: Map<ThreadId, ReadonlySet<string>>,
): Promise<boolean> {
  if (turn.role !== "user") return false;
  let handedBack = handedBackByThread.get(turn.threadId);
  if (!handedBack) {
    handedBack = await turns.listHandedBackIds(turn.threadId);
    handedBackByThread.set(turn.threadId, handedBack);
  }
  return handedBack.has(turn.id);
}

/**
 * Per-path forgetting check matching `forgottenIdsOnPath` (§3.2): while walking backwards from
 * `leaf`, `liveIdsAfter` holds non-handed-back turn IDs strictly after `turn` on the path, and
 * `seenClosingByThread` holds thread IDs with a non-handed-back closing turn strictly after `turn`.
 */
function isForgottenDuringWalk(
  turn: Turn,
  liveIdsAfter: ReadonlySet<string>,
  seenClosingByThread: ReadonlySet<string>,
): boolean {
  if (turn.forgottenBy == null) return false;
  return (
    turn.forgottenBy === turn.id ||
    liveIdsAfter.has(turn.forgottenBy) ||
    seenClosingByThread.has(turn.threadId)
  );
}

export async function latestRowAt(
  turns: LatestRowTurns,
  leaf: TurnId | null,
): Promise<{ latest: Turn | null; walkedOver: Turn[] }> {
  const graph = turnGraph(turns);
  const handedBackByThread = new Map<ThreadId, ReadonlySet<string>>();
  const walkedOver: Turn[] = [];
  const seen = new Set<string>();
  const liveIdsAfter = new Set<string>();
  const emptyClosing = new Set<string>();
  let current = leaf ? await graph.findById(leaf) : null;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (!(await isHandedBackUserTurn(turns, current, handedBackByThread))) {
      if (!isForgottenDuringWalk(current, liveIdsAfter, emptyClosing)) {
        if (isClosingRow(current)) return { latest: current, walkedOver };
        walkedOver.push(current);
      }
      liveIdsAfter.add(current.id);
    }
    current = current.prevTurnId ? await graph.findById(current.prevTurnId as TurnId) : null;
  }
  return { latest: null, walkedOver };
}

export async function firstClosingRowAfter(
  turns: LatestRowTurns,
  leaf: TurnId | null,
  turnId: string,
): Promise<Turn | null> {
  const graph = turnGraph(turns);
  const handedBackByThread = new Map<ThreadId, ReadonlySet<string>>();
  const seen = new Set<string>();
  const liveIdsAfter = new Set<string>();
  const seenClosingByThread = new Set<string>();
  let latest: Turn | null = null;
  let nearest: Turn | null = null;
  let current = leaf ? await graph.findById(leaf) : null;
  while (current && !seen.has(current.id)) {
    if (current.id === turnId) return nearest;
    seen.add(current.id);
    if (!(await isHandedBackUserTurn(turns, current, handedBackByThread))) {
      const forgotten = isForgottenDuringWalk(current, liveIdsAfter, seenClosingByThread);
      if (isClosingRow(current)) {
        if (!forgotten) {
          latest ??= current;
          nearest = current;
        }
        seenClosingByThread.add(current.threadId);
      }
      liveIdsAfter.add(current.id);
    }
    current = current.prevTurnId ? await graph.findById(current.prevTurnId as TurnId) : null;
  }
  return latest;
}
