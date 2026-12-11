import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { isClosingRow, type Turn } from "@meridian/contracts/threads";
import type { TurnRepository } from "../../threads/index.js";
import { type TURN_GRAPH, turnGraph } from "../../threads/ports/turn-graph.js";

export type LatestRowTurns = Pick<TurnRepository, typeof TURN_GRAPH | "listHandedBackIds">;

async function isInConversation(
  turns: Pick<TurnRepository, "listHandedBackIds">,
  turn: Turn,
  handedBackByThread: Map<ThreadId, ReadonlySet<string>>,
): Promise<boolean> {
  if (turn.forgottenBy != null) return false;
  if (turn.role !== "user") return true;
  let handedBack = handedBackByThread.get(turn.threadId);
  if (!handedBack) {
    handedBack = await turns.listHandedBackIds(turn.threadId);
    handedBackByThread.set(turn.threadId, handedBack);
  }
  return !handedBack.has(turn.id);
}

export async function latestRowAt(
  turns: LatestRowTurns,
  leaf: TurnId | null,
): Promise<{ latest: Turn | null; walkedOver: Turn[] }> {
  const graph = turnGraph(turns);
  const handedBackByThread = new Map<ThreadId, ReadonlySet<string>>();
  const walkedOver: Turn[] = [];
  const seen = new Set<string>();
  let current = leaf ? await graph.findById(leaf) : null;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    if (await isInConversation(turns, current, handedBackByThread)) {
      if (isClosingRow(current)) return { latest: current, walkedOver };
      walkedOver.push(current);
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
  let latest: Turn | null = null;
  let nearest: Turn | null = null;
  let current = leaf ? await graph.findById(leaf) : null;
  while (current && !seen.has(current.id)) {
    if (current.id === turnId) return nearest;
    seen.add(current.id);
    if (isClosingRow(current) && (await isInConversation(turns, current, handedBackByThread))) {
      latest ??= current;
      nearest = current;
    }
    current = current.prevTurnId ? await graph.findById(current.prevTurnId as TurnId) : null;
  }
  return latest;
}
