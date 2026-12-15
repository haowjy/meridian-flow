import type { Turn } from "@meridian/contracts/protocol";

export type ComposerRun = { kind: "reply" } | null;

function inProgress(turn: Turn): boolean {
  return turn.status === "pending" || turn.status === "streaming";
}

export function composerRun(turns: readonly Turn[]): ComposerRun {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (!turn) continue;
    if (turn.role === "assistant") {
      if (turn.status === "streaming") return { kind: "reply" };
      if (!inProgress(turn)) break;
    }
  }
  return null;
}
