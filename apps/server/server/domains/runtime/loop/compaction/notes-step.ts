import type { ThreadId } from "@meridian/contracts/runtime";
import type { Block, OrchestratorEvent, Turn } from "@meridian/contracts/threads";
import {
  activeCompaction,
  compactionNotesMetadata,
  isCompactionNotesTurn,
  nextTurnPosition,
} from "../../../threads/index.js";
import { contentForBlockInput, localBlockFromEvent } from "../block-helpers.js";
import { createLocalTurn } from "../controls/local-turn.js";

export function hasUncompactedCompactionNotes(turns: readonly Turn[]): boolean {
  const latest = activeCompaction(turns);
  return turns.some(
    (turn) => (!latest || turn.position > latest.position) && isCompactionNotesTurn(turn),
  );
}

export function prepareCompactionNotes(input: { threadId: ThreadId; turns: Turn[] }): {
  turns: Turn[];
  blocks: Block[];
  events: OrchestratorEvent[];
} {
  const leaf = input.turns.at(-1);
  if (!leaf) throw new Error("Compaction notes step requires a prior turn");
  const turn = createLocalTurn({
    threadId: input.threadId,
    position: nextTurnPosition(leaf),
    prevTurnId: leaf.id,
    role: "system",
    origin: "system",
    status: "complete",
    metadata: compactionNotesMetadata(),
  });
  const block = contentForBlockInput({
    id: turn.id,
    turnId: turn.id,
    blockType: "text",
    sequence: 0,
    textContent:
      "This conversation is nearing its context limit and will be summarized soon. Keep working normally, and save durable canon or world state in the Space and working notes in `.meridian/scratch/` as needed.",
    status: "complete",
  });
  return {
    turns: [turn],
    blocks: [localBlockFromEvent(block)],
    events: [
      { type: "turn.created", turn },
      { type: "block.upserted", block },
    ],
  };
}
