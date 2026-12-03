import type { DocumentView } from "@meridian/agent-edit";
import type { Block } from "@meridian/contracts/threads";
import {
  type ContentPart,
  estimateModelJsonTokens,
  splitOversizedText,
  type TokenizerFamily,
  ToolCallPairing,
  type ToolUsePart,
} from "@meridian-flow/runtime/gateway";
import { isCompactionSummaryTurn } from "../../threads/index.js";
import type { ProjectedActiveHistory } from "../loop/compaction/index.js";
import { turnContextMessages } from "../loop/context-builder.js";

const EXCERPT_CHARACTERS = 1200;

function renderPart(part: ContentPart): string {
  if (part.type === "text") return part.text;
  if (part.type === "media") return `[media: ${part.filename ?? part.mediaType}]`;
  return JSON.stringify(part);
}

function resultExcerpt(part: ContentPart, call: ToolUsePart | undefined, rendered: string): string {
  if (part.type !== "tool_result" || rendered.length <= EXCERPT_CHARACTERS) return rendered;
  const uri = call?.toolName === "read" ? call.input.path : undefined;
  return typeof uri === "string"
    ? `Tool result for ${uri}${part.isError ? " (error)" : ""} (excerpt; re-read this URI for the full document):
${rendered.slice(0, EXCERPT_CHARACTERS)}`
    : rendered;
}

export function transcriptSegments(
  projection: ProjectedActiveHistory,
  budget: number,
  tokenizer: TokenizerFamily,
  view: DocumentView,
): string[] {
  const byTurn = new Map<string, Block[]>();
  for (const block of projection.blocks) {
    const blocks = byTurn.get(block.turnId) ?? [];
    blocks.push(block);
    byTurn.set(block.turnId, blocks);
  }
  const result: string[] = [];
  for (const turn of projection.turns) {
    if (turn.role === "compaction") continue;
    const blocks = byTurn.get(turn.id) ?? [];
    const label = isCompactionSummaryTurn(turn)
      ? "Prior context (previous conversation summary)"
      : turn.role;
    const wrap = (parts: string[]) => `[${label}]\n${parts.join("\n")}`;
    const fits = (value: string) => estimateModelJsonTokens(`\n\n${value}`, tokenizer) < budget;
    let content = turnContextMessages(turn, blocks, view)
      .flatMap((message): readonly ContentPart[] => message.content)
      .filter((part) => part.type !== "reasoning");
    let parts = content.map(renderPart);
    if (!parts.some(Boolean)) continue;
    if (turn.role === "system" && !fits(wrap(parts))) {
      content = [...blocks]
        .sort((a, b) => a.sequence - b.sequence)
        .flatMap((block) => turnContextMessages(turn, [block], view))
        .flatMap((message): readonly ContentPart[] => message.content)
        .filter((part) => part.type !== "reasoning");
      parts = content.map(renderPart);
    }
    if (!fits(wrap(parts))) {
      const calls = new ToolCallPairing<ToolUsePart>();
      parts = parts.map((rendered, index) => {
        const part = content[index] as ContentPart;
        if (part.type === "tool_use") calls.call(part.toolCallId, part);
        return resultExcerpt(
          part,
          part.type === "tool_result" ? calls.answer(part.toolCallId) : undefined,
          rendered,
        );
      });
    }
    if (fits(wrap(parts))) {
      result.push(wrap(parts));
      continue;
    }
    let chunk: string[] = [];
    const headerTokens = estimateModelJsonTokens(`\n\n${wrap([])}`, tokenizer);
    let chunkTokens = headerTokens;
    for (const part of parts.filter(Boolean)) {
      if (!fits(wrap([part]))) {
        if (chunk.length) {
          result.push(wrap(chunk));
          chunk = [];
          chunkTokens = headerTokens;
        }
        for (const piece of splitOversizedText(part, (value) => fits(wrap([value])))) {
          result.push(wrap([piece]));
        }
        continue;
      }
      const partTokens = estimateModelJsonTokens(`\n${part}`, tokenizer);
      if (chunk.length && chunkTokens + partTokens >= budget) {
        result.push(wrap(chunk));
        chunk = [];
        chunkTokens = headerTokens;
      }
      chunk.push(part);
      chunkTokens += partTokens;
    }
    if (chunk.length) result.push(wrap(chunk));
  }
  return result;
}
