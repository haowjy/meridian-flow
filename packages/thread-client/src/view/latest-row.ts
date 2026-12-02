import type { Turn } from "@meridian/contracts/protocol";
import { isClosingRow, isHandoffSeed } from "@meridian/contracts/threads";

export function latestRow(turns: readonly Turn[]): { turn: Turn; index: number } | null {
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn && isClosingRow(turn)) return { turn, index };
  }
  return null;
}

// A running reply can finish ahead of a retry. A reply that has already
// finished is a decision to carry on without the brief.
export function retryableHandoffSeed(turns: readonly Turn[]): Turn | null {
  let continued = false;
  let replying = false;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (!turn) continue;
    if (isHandoffSeed(turn)) return !continued || replying ? turn : null;
    if (!isClosingRow(turn)) continue;
    continued = true;
    if (turn.role === "assistant" && turn.status === "complete") return null;
    if (turn.role !== "user" && (turn.status === "streaming" || turn.status === "pending"))
      replying = true;
  }
  return null;
}
