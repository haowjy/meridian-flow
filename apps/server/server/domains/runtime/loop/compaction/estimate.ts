import type { Block, Turn } from "@meridian/contracts/threads";
import {
  estimateModelJsonTokens,
  estimateModelPartTokens,
  type TokenizerFamily,
} from "@meridian-flow/runtime/gateway";

function blockModelPart(block: Block): unknown {
  const content =
    block.content !== null && typeof block.content === "object" && !Array.isArray(block.content)
      ? (block.content as Record<string, unknown>)
      : {};
  switch (block.blockType) {
    case "text":
      return {
        type: "text",
        text:
          block.textContent ??
          (typeof content.text === "string"
            ? content.text
            : typeof block.content === "string"
              ? block.content
              : ""),
      };
    case "reasoning":
      return {
        type: "reasoning",
        ...content,
        text: typeof content.text === "string" ? content.text : (block.textContent ?? ""),
      };
    case "media":
    case "tool_use":
    case "tool_result":
      return { type: block.blockType, ...content };
    default:
      return { type: block.blockType, content: block.content };
  }
}

function estimateBlockTokens(block: Block, tokenizer: TokenizerFamily): number {
  const part = blockModelPart(block);
  if (
    part !== null &&
    typeof part === "object" &&
    !Array.isArray(part) &&
    (part as Record<string, unknown>).type === "media" &&
    "ref" in part
  ) {
    return estimateModelJsonTokens(part, tokenizer);
  }
  return estimateModelPartTokens(part, tokenizer);
}

export function estimateTurnTokens(
  turn: Turn,
  blocks: readonly Block[],
  tokenizer: TokenizerFamily,
): number {
  const { elisions: _elisions, ...metadata } = (turn.metadata ?? {}) as Record<string, unknown>;
  const headerTokens = estimateModelJsonTokens(
    { role: turn.role, metadata: turn.role === "compaction" ? metadata : turn.metadata },
    tokenizer,
  );
  return (
    headerTokens + blocks.reduce((sum, block) => sum + estimateBlockTokens(block, tokenizer), 0)
  );
}
