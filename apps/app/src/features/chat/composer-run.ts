import type { Turn } from "@meridian/contracts/protocol";

export function replyStreaming(turns: readonly Turn[]): boolean {
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index];
    if (turn?.role !== "assistant") continue;
    if (turn.status === "streaming") return true;
    if (turn.status !== "pending") return false;
  }
  return false;
}
