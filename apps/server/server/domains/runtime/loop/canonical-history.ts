import { type ComponentBlockContent, parseInvocationCard } from "@meridian/contracts/components";
import { referenceOccurrenceContent, userTextBlockModelText } from "@meridian/contracts/protocol";
import type {
  Block,
  StoredMediaPart,
  StoredTextPart,
  ToolContentPart,
  Turn,
} from "@meridian/contracts/threads";
import type { MediaPart } from "@meridian-flow/runtime/gateway";
import {
  type CanonicalPart,
  type CanonicalTurn,
  formatToolReceipt,
  type ToolReceiptCall,
} from "@meridian-flow/runtime/history";
import { orderTurnsByPosition, SystemUpdateMetadataCodec } from "../../threads/index.js";
import { componentModelText } from "./prompt/component-model-text.js";
import { describeMedia } from "./prompt/media-context.js";
import { referenceReadText } from "./prompt/reference-context.js";

const MAX_RECEIPT_SUBJECT = 120;

export function toCanonicalTurn(turn: Turn, blocks: readonly Block[]): CanonicalTurn {
  const ordered = [...blocks].sort((a, b) => a.sequence - b.sequence);
  const update = SystemUpdateMetadataCodec.safeParse(turn.metadata);
  const parts: CanonicalPart[] = [];
  const includedRefs = new Set<string>();

  // A writer message is stored as one text block per chip; the harness joins parts with
  // newlines, so adjacent user text blocks become one part to keep the message on one line.
  let userText: { type: "text"; text: string } | null = null;

  for (const block of ordered) {
    if (block.blockType !== "text") userText = null;
    switch (block.blockType) {
      case "text": {
        if (turn.role !== "user") {
          if (block.textContent) parts.push({ type: "text", text: block.textContent });
          break;
        }
        const value = userTextBlockModelText(block);
        if (!value) break;
        if (userText) userText.text += value;
        else {
          userText = { type: "text", text: value };
          parts.push(userText);
        }
        break;
      }
      case "media": {
        const media = block.content as {
          mediaType?: unknown;
          filename?: unknown;
        } | null;
        if (typeof media?.mediaType === "string" && media.mediaType.length > 0) {
          parts.push({
            type: "media",
            mediaType: media.mediaType,
            ...(typeof media.filename === "string" && media.filename.length > 0
              ? { filename: media.filename }
              : {}),
          });
        }
        break;
      }
      case "reasoning": {
        const content = isRecord(block.content) ? block.content : null;
        const reasoningText =
          typeof content?.text === "string" ? content.text : (block.textContent ?? "");
        const providerOptions = isRecord(content?.providerOptions) ? content.providerOptions : null;
        const meridian = isRecord(providerOptions?.meridian) ? providerOptions.meridian : null;
        const anthropic = isRecord(providerOptions?.anthropic) ? providerOptions.anthropic : null;
        const provider = typeof meridian?.provider === "string" ? meridian.provider : undefined;
        const model = typeof meridian?.model === "string" ? meridian.model : undefined;
        const signature =
          typeof anthropic?.signature === "string" ? anthropic.signature : undefined;
        if (reasoningText) {
          parts.push({
            type: "reasoning",
            text: reasoningText,
            ...(provider ? { provider } : {}),
            ...(model ? { model } : {}),
            ...(signature ? { signature } : {}),
          });
        }
        break;
      }
      case "tool_use": {
        const content = isRecord(block.content) ? block.content : null;
        parts.push({
          type: "tool_use",
          id: typeof content?.toolCallId === "string" ? content.toolCallId : "",
          name: typeof content?.toolName === "string" ? content.toolName : "",
          input: content?.input ?? {},
        });
        break;
      }
      case "tool_result": {
        const content = isRecord(block.content) ? block.content : null;
        const rawParts = Array.isArray(content?.content)
          ? (content.content as (ToolContentPart | MediaPart)[])
          : [];
        const rendered = rawParts
          .map((part) => {
            if (part.type === "media") {
              if ("source" in part) return `[media ${part.mediaType}]`;
              return describeMedia(part as StoredMediaPart);
            }
            return (part as StoredTextPart).text;
          })
          .filter(Boolean)
          .join("\n");
        parts.push({
          type: "tool_result",
          toolCallId: typeof content?.toolCallId === "string" ? content.toolCallId : "",
          text: rendered,
          ...(content?.isError === true ? { isError: true } : {}),
        });
        break;
      }
      case "custom": {
        const content = block.content as ComponentBlockContent;
        if (turn.role === "system" || turn.role === "compaction") {
          const text = componentModelText(content);
          if (text) parts.push({ type: "text", text });
        } else if (turn.role === "user") {
          if (content.kind === "thread-reference" || parseInvocationCard(content)) {
            const text = componentModelText(content);
            if (text) parts.push({ type: "text", text });
          }
          const reference = referenceOccurrenceContent(block);
          if (reference?.kind === "document" && reference.read) {
            const key = `${reference.documentId}\0${reference.uri}`;
            if (!includedRefs.has(key)) {
              includedRefs.add(key);
              parts.push({
                type: "text",
                text: `Reference read result for ${reference.uri}:\n${referenceReadText(reference.read.result)}`,
              });
              const media = reference.read.media;
              if (typeof media === "string") {
                parts.push({ type: "text", text: media });
              } else if (isRecord(media) && typeof media.mediaType === "string") {
                parts.push({ type: "media", mediaType: media.mediaType });
              }
            }
          }
        }
        break;
      }
    }
  }

  return {
    id: turn.id,
    role: turn.role,
    status: turn.status,
    runnerKind: turn.runnerKind,
    forgottenByTurnId: turn.forgottenBy,
    ...(update.success ? { systemUpdateSection: update.data.section } : {}),
    parts,
  };
}

export function toCanonicalTurns(
  turns: readonly Turn[],
  blocks: readonly Block[],
): CanonicalTurn[] {
  const blocksByTurn = new Map<string, Block[]>();
  for (const block of blocks) {
    const key = block.turnId as string;
    const list = blocksByTurn.get(key) ?? [];
    list.push(block);
    blocksByTurn.set(key, list);
  }
  return orderTurnsByPosition(turns).map((turn) =>
    toCanonicalTurn(turn, blocksByTurn.get(turn.id as string) ?? []),
  );
}

export function formatFlowToolReceipt(call: ToolReceiptCall): string {
  const subject = flowReceiptSubject(call.name, call.input);
  if (subject === null) return formatToolReceipt(call);
  const status = !call.result
    ? "no result"
    : `${call.result.isError ? "error" : "ok"}${call.result.pruned ? ", output pruned" : ""}`;
  return `[${call.name}${subject ? `: ${subject}` : ""} → ${status}]`;
}

function flowReceiptSubject(name: string, input: unknown): string | null {
  switch (name) {
    case "read":
    case "write":
    case "edit":
    case "delete":
    case "undo":
      return clip(strField(input, "path"));
    case "move": {
      const from = formatMoveFrom(input);
      const to = strField(input, "to") || strField(input, "destination");
      if (from && to) return clip(`${from} -> ${to}`);
      return clip(from || to);
    }
    case "ls":
      return clip(strField(input, "path") || strField(input, "glob"));
    case "grep": {
      const pattern = strField(input, "pattern");
      const path = strField(input, "path");
      if (pattern && path) return clip(`${pattern} in ${path}`);
      return clip(pattern || path);
    }
    case "work": {
      const command = strField(input, "command");
      const target = strField(input, "work") || strField(input, "name") || strField(input, "mode");
      return clip(target ? `${command} ${target}` : command);
    }
    case "bash":
      return clip(strField(input, "command"));
    default:
      return null;
  }
}

function formatMoveFrom(input: unknown): string {
  if (!isRecord(input)) return "";
  const raw = input.from ?? input.source;
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string").join(", ");
  }
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strField(input: unknown, key: string): string {
  if (!isRecord(input)) return "";
  const value = input[key];
  return typeof value === "string" ? value : "";
}

function clip(value: string): string {
  const line = value.replace(/\s+/g, " ").trim();
  if (line.length <= MAX_RECEIPT_SUBJECT) return line;
  let end = MAX_RECEIPT_SUBJECT - 1;
  const code = line.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return `${line.slice(0, end)}…`;
}

export function sinceLastCompaction(turns: readonly Turn[]) {
  const boundary = turns.findLastIndex(
    (turn) => turn.role === "compaction" && turn.status === "complete" && !turn.forgottenBy,
  );
  return turns
    .slice(boundary + 1)
    .map((turn) => ({ ...turn, forgottenByTurnId: turn.forgottenBy }));
}
