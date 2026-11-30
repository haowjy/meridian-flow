import type { Turn } from "@meridian/contracts/threads";
import { askToolResults, threadAsk } from "../../threads/domain/ask.js";
import type { AskRepository, BlockRepository, StoredAsk } from "../../threads/index.js";
import { contentForBlockInput } from "../loop/block-helpers.js";
import { jsonContent } from "../tools/tool-content.js";

export function resolveAskReply(asks: Pick<AskRepository, "resolveLive">, ask: StoredAsk) {
  return asks.resolveLive({
    id: ask.id,
    status: "answered",
    resolution: { kind: "replied" },
    resolvedAt: new Date(),
  });
}

export async function askSettlement(
  blocksRepo: Pick<BlockRepository, "listByTurn">,
  turn: Turn,
  ask: StoredAsk,
) {
  const cancelled = ask.resolution?.kind === "cancelled";
  const blocks = await blocksRepo.listByTurn(turn.id);
  const firstSequence = Math.max(-1, ...blocks.map((candidate) => candidate.sequence)) + 1;
  const results = askToolResults(ask).map(({ toolCallId, result }, index) => {
    const shaped = { content: jsonContent(result), result, isError: false };
    const block = contentForBlockInput({
      turnId: turn.id,
      blockType: "tool_result",
      sequence: firstSequence + index,
      content: { toolCallId, ...shaped },
      status: "complete",
    });
    return { block, toolResult: { type: "tool.result" as const, toolCallId, ...shaped } };
  });
  const completed = {
    ...turn,
    status: !cancelled ? ("complete" as const) : ("cancelled" as const),
    completedAt: new Date().toISOString(),
  };

  return {
    turn: completed,
    events: [
      ...results.flatMap(({ block, toolResult }) => [
        { type: "block.upserted" as const, block },
        toolResult,
      ]),
      cancelled
        ? { type: "turn.cancelled" as const, turn: completed }
        : { type: "turn.completed" as const, turn: completed },
      { type: "ask.updated" as const, ask: threadAsk(ask) },
    ],
  };
}
