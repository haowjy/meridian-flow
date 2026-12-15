import { type ComponentBlockContent, parseInvocationCard } from "@meridian/contracts/components";
import {
  referenceOccurrenceContent,
  unavailableReferenceModelText,
} from "@meridian/contracts/protocol";
import type {
  Block,
  StoredMediaPart,
  StoredTextPart,
  Thread,
  ToolContentPart,
  Turn,
} from "@meridian/contracts/threads";
import type {
  AssistantContentPart,
  MediaPart,
  Message,
  ReasoningPart,
  TextPart,
  Tool,
  ToolUsePart,
} from "@meridian-flow/runtime/gateway";
import { assistant, system, text, toolResult } from "@meridian-flow/runtime/gateway";
import { projectHistoryForRunner } from "@meridian-flow/runtime/history";
import type { Notice } from "../../../notices/index.js";
import { type EventSink, emitEvent } from "../../../observability/index.js";
import {
  ChildCompletionMetadataCodec,
  ChildCompletionMetadataTagCodec,
  orderTurnsByPosition,
  SystemUpdateMetadataCodec,
} from "../../../threads/index.js";
import { formatFlowToolReceipt, toCanonicalTurn } from "../canonical-history.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import { systemUpdate } from "../system-update.js";
import { componentModelText } from "./component-model-text.js";
import { assembleComposedSystemPrompt, isThreadPromptFrozen } from "./composed-system-prompt.js";
import { describeMedia } from "./media-context.js";
import { referenceReadText } from "./reference-context.js";

export interface BuildContextInput {
  thread: Thread;
  turns: Turn[];
  blocks: Block[];
  systemPrompt?: string;
  tools?: Tool[];
  recordedCalls?: ReadonlyMap<string, readonly string[]>;
  eventSink?: EventSink;
}

const CONNECTION_CALL_TOOLS: ReadonlySet<string> = new Set(["mcp_call", "mcp_run"]);

export const connectionCallKey = (turnId: string, toolCallId: string) => `${turnId}\n${toolCallId}`;

export function turnsWithUnfinishedConnectionCalls(
  turns: readonly Turn[],
  blocks: readonly Block[],
): string[] {
  const answered = new Set(
    blocks.flatMap((block) =>
      block.blockType === "tool_result"
        ? [
            connectionCallKey(
              block.turnId as string,
              (block.content as { toolCallId?: string })?.toolCallId ?? "",
            ),
          ]
        : [],
    ),
  );
  const open = new Set<string>();
  for (const block of blocks) {
    if (block.blockType !== "tool_use") continue;
    const content = block.content as { toolCallId?: string; toolName?: string } | null;
    if (
      CONNECTION_CALL_TOOLS.has(content?.toolName ?? "") &&
      !answered.has(connectionCallKey(block.turnId as string, content?.toolCallId ?? ""))
    )
      open.add(block.turnId as string);
  }
  return turns.filter((turn) => open.has(turn.id as string)).map((turn) => turn.id as string);
}

export function buildContext(input: BuildContextInput): {
  messages: Message[];
  tools?: Tool[];
} {
  reportPersistedContractFailures(input);
  const messages: Message[] = [];
  const sourceTurnByMessage = new Map<Message, Turn>();

  if (isThreadPromptFrozen(input.thread) && input.systemPrompt === undefined)
    throw new Error(`Prompt bake is required for frozen thread ${input.thread.id}`);
  messages.push(system(input.systemPrompt ?? assembleComposedSystemPrompt({})));

  const blocksByTurn = new Map<string, Block[]>();
  for (const block of input.blocks) {
    const key = block.turnId as string;
    const list = blocksByTurn.get(key) ?? [];
    list.push(block);
    blocksByTurn.set(key, list);
  }

  for (const turn of orderTurnsByPosition(input.turns)) {
    const turnBlocks = blocksByTurn.get(turn.id as string) ?? [];
    const rendered = turnContextMessages(turn, turnBlocks);
    for (const message of rendered) {
      messages.push(message);
      if (message.role === "assistant") sourceTurnByMessage.set(message, turn);
    }
  }

  return {
    messages: ensureFirstNonSystemIsUser(
      mergeAdjacentUserMessages(
        completeToolResultGroups(messages, sourceTurnByMessage, input.recordedCalls),
      ),
    ),
    tools: input.tools?.length ? input.tools : undefined,
  };
}

export function turnContextMessages(turn: Turn, blocks: readonly Block[]): Message[] {
  const messages: Message[] = [];
  const turnBlocks = [...blocks].sort((a, b) => a.sequence - b.sequence);
  const update = SystemUpdateMetadataCodec.safeParse(turn.metadata);
  if (turn.role === "user") {
    const parts = userTurnContentParts(turnBlocks);
    if (parts.length > 0) {
      messages.push({
        role: "user",
        content: update.success
          ? [
              text(
                systemUpdate(
                  parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
                ),
              ),
              ...parts.filter((part) => part.type !== "text"),
            ]
          : parts,
      });
    }
    return messages;
  }
  if (turn.role === "system") {
    const textParts = turnBlocks
      .flatMap((b) =>
        b.blockType === "text" && b.textContent
          ? [b.textContent]
          : b.blockType === "custom"
            ? [componentModelText(b.content as ComponentBlockContent)].filter(
                (v): v is string => !!v,
              )
            : [],
      )
      .join("\n");
    if (textParts) messages.push({ role: "user", content: [text(systemUpdate(textParts))] });
    return messages;
  }

  if (turn.role === "assistant") {
    if ((turn.runnerKind ?? LOOP_RUNNER) !== LOOP_RUNNER) {
      return projectHistoryForRunner(
        [toCanonicalTurn(turn, turnBlocks)],
        { kind: "loop" },
        { formatToolReceipt: formatFlowToolReceipt },
      ).messages;
    }
    const assistantParts: AssistantContentPart[] = [];
    for (const block of turnBlocks) {
      if (block.blockType === "tool_result") {
        if (assistantParts.length > 0) {
          const message = assistant(assistantParts.slice());
          messages.push(message);
          assistantParts.length = 0;
        }
        const content = block.content as unknown as {
          toolCallId?: string;
          content: (ToolContentPart | MediaPart)[];
          isError?: boolean;
        };
        messages.push(
          toolResult(
            content.toolCallId ?? "",
            storedContentParts(content.content),
            content.isError,
          ),
        );
        continue;
      }
      const part = blockToAssistantPart(block);
      if (part) assistantParts.push(part);
    }
    if (assistantParts.length > 0) {
      const message = assistant(assistantParts.slice());
      messages.push(message);
    }
  }

  return messages;
}

function reportPersistedContractFailures(input: BuildContextInput): void {
  if (!input.eventSink) return;
  const threadId = input.thread.id as string;
  for (const turn of input.turns) {
    const metadata = turn.metadata;
    if (
      ChildCompletionMetadataTagCodec.safeParse(metadata).success &&
      !ChildCompletionMetadataCodec.safeParse(metadata).success
    ) {
      emitEvent(input.eventSink, {
        level: "warn",
        source: "runtime.context_builder",
        name: "chat.persisted_contract.invalid",
        correlation: { threadId, turnId: turn.id as string },
        sensitivity: "safe",
        payload: { field: "subagent_update" },
      });
    }
  }
  for (const block of input.blocks) {
    if (block.blockType !== "custom") continue;
    const content = block.content;
    if (
      !content ||
      typeof content !== "object" ||
      Array.isArray(content) ||
      content.kind !== "helper-result" ||
      parseInvocationCard(content)
    ) {
      continue;
    }
    emitEvent(input.eventSink, {
      level: "warn",
      source: "runtime.context_builder",
      name: "chat.persisted_contract.invalid",
      correlation: { threadId, turnId: block.turnId as string },
      sensitivity: "safe",
      payload: { field: "invocation_card" },
    });
  }
}

function ensureFirstNonSystemIsUser(messages: readonly Message[]): Message[] {
  const firstNonSystem = messages.findIndex((message) => message.role !== "system");
  if (firstNonSystem < 0 || messages[firstNonSystem]?.role === "user") return [...messages];
  return [
    ...messages.slice(0, firstNonSystem),
    { role: "user", content: [text("[Earlier edits made via external MCP.]")] },
    ...messages.slice(firstNonSystem),
  ];
}

function mergeAdjacentUserMessages(messages: readonly Message[]): Message[] {
  const merged: Message[] = [];
  for (const message of messages) {
    const previous = merged.at(-1);
    if (previous?.role === "user" && message.role === "user") {
      merged[merged.length - 1] = {
        role: "user",
        content: [...previous.content, ...message.content],
      };
    } else {
      merged.push(message);
    }
  }
  return merged;
}

function completeToolResultGroups(
  messages: readonly Message[],
  sourceTurnByMessage: ReadonlyMap<Message, Turn>,
  recordedCalls: ReadonlyMap<string, readonly string[]> = new Map(),
): Message[] {
  const completed: Message[] = [];

  for (let index = 0; index < messages.length; index++) {
    const message = messages[index];
    completed.push(message);
    if (message.role !== "assistant") continue;

    const missingResultIds = new Set(
      message.content.flatMap((part) => (part.type === "tool_use" ? [part.toolCallId] : [])),
    );
    const sourceTurn = sourceTurnByMessage.get(message);
    if (missingResultIds.size === 0) continue;

    let nextIndex = index + 1;
    while (messages[nextIndex]?.role === "tool") {
      const toolMessage = messages[nextIndex];
      completed.push(toolMessage);
      for (const part of toolMessage.content) {
        if (part.type === "tool_result") missingResultIds.delete(part.toolCallId);
      }
      nextIndex++;
    }
    index = nextIndex - 1;

    const unfinished =
      sourceTurn?.status === "cancelled"
        ? "Tool call cancelled; no result recorded."
        : "Tool call did not finish: the turn ended before it returned (for example, Flow's server restarted); no result recorded.";
    const missingResultMessage = `${unfinished} Side effects unknown.`;
    for (const toolCallId of missingResultIds) {
      const recorded = sourceTurn
        ? recordedCalls.get(connectionCallKey(sourceTurn.id, toolCallId))
        : undefined;
      const stub = recorded?.length
        ? `${unfinished}\n${recorded.join("\n")}`
        : missingResultMessage;
      completed.push(toolResult(toolCallId, [text(stub)], true));
    }
  }

  return completed;
}

function storedContentParts(
  parts: readonly (ToolContentPart | MediaPart)[],
): (TextPart | MediaPart)[] {
  return parts.map((part) =>
    part.type === "media" && "source" in part
      ? part
      : text(
          part.type === "media"
            ? describeMedia(part as StoredMediaPart)
            : (part as StoredTextPart).text,
        ),
  );
}

function userTurnContentParts(blocks: readonly Block[]): (TextPart | MediaPart)[] {
  const parts: (TextPart | MediaPart)[] = [];
  for (const block of blocks) {
    const part = blockToUserPart(block);
    if (part) parts.push(part);
  }
  const included = new Set<string>();
  for (const block of blocks) {
    if (block.blockType === "custom") {
      const content = block.content as ComponentBlockContent;
      if (content.kind === "thread-reference") {
        const modelText = componentModelText(content);
        if (modelText) parts.push(text(`\n\n${modelText}`));
      }
    }
    const reference = referenceOccurrenceContent(block);
    if (reference?.kind !== "document" || !reference.read) continue;
    const key = `${reference.documentId}\0${reference.uri}`;
    if (included.has(key)) continue;
    included.add(key);
    parts.push(
      text(
        `\n\nReference read result for ${reference.uri}:\n${referenceReadText(reference.read.result)}`,
      ),
    );
    const media = reference.read.media;
    if (typeof media === "string") parts.push(text(`\n${media}`));
    else if (media) parts.push(media as unknown as MediaPart);
  }
  return parts;
}

function blockToUserPart(block: Block): TextPart | MediaPart | null {
  switch (block.blockType) {
    case "text": {
      const reference = referenceOccurrenceContent(block);
      if (reference?.unavailable) {
        return text(unavailableReferenceModelText(reference));
      }
      return block.textContent ? text(block.textContent) : null;
    }
    case "media": {
      const image = block.content as Partial<MediaPart> | null;
      return image?.type === "media" && image.source ? (image as MediaPart) : null;
    }
    default:
      return null;
  }
}

function blockToAssistantPart(block: Block): AssistantContentPart | null {
  switch (block.blockType) {
    case "text":
      return block.textContent ? text(block.textContent) : null;
    case "reasoning": {
      const content =
        block.content && typeof block.content === "object" && !Array.isArray(block.content)
          ? (block.content as {
              text?: unknown;
              providerOptions?: unknown;
            })
          : null;
      const reasoningText =
        typeof content?.text === "string" ? content.text : (block.textContent ?? "");
      const hasProviderOptions =
        content?.providerOptions &&
        typeof content.providerOptions === "object" &&
        !Array.isArray(content.providerOptions);
      if (!reasoningText && !hasProviderOptions) return null;
      return {
        type: "reasoning",
        text: reasoningText,
        ...(hasProviderOptions
          ? { providerOptions: content.providerOptions as ReasoningPart["providerOptions"] }
          : {}),
      };
    }
    case "tool_use": {
      const content = block.content as {
        toolCallId?: string;
        toolName?: string;
        input?: Record<string, unknown>;
      } | null;
      return {
        type: "tool_use",
        toolCallId: content?.toolCallId ?? "",
        toolName: content?.toolName ?? "",
        input: content?.input ?? {},
      } satisfies ToolUsePart;
    }
    default:
      return null;
  }
}

export function formatNotices(notices: readonly Notice[]): string {
  const sections: string[] = [];
  const undoNotices = notices.filter((notice) => notice.kind === "undo");
  if (undoNotices.length > 0) sections.push(formatUndoNotices(undoNotices));
  for (const notice of notices) {
    if (notice.kind === "undo") continue;
    sections.push(formatNotice(notice));
  }
  return sections.filter(Boolean).join("\n\n");
}

function formatNotice(notice: Notice): string {
  return notice.message;
}

function formatUndoNotices(notices: readonly Notice[]): string {
  const grouped = new Map<string, string>();
  for (const { data } of notices) {
    if (typeof data.turnId !== "string") continue;
    const uri = typeof data.uri === "string" ? data.uri : "";
    grouped.set(uri || data.turnId, filenameFromUri(uri) || uri || data.turnId);
  }
  if (grouped.size === 0) return "";
  return [
    "The user reversed the following edits before this message:",
    ...Array.from(grouped.values(), (label) => `- ${label}`),
    "They are signaling these changes were unwanted.",
  ].join("\n");
}

function filenameFromUri(uri: string): string {
  const withoutQuery = uri.split(/[?#]/, 1)[0] ?? uri;
  const trimmed = withoutQuery.replace(/\/+$/, "");
  const lastSlash = trimmed.lastIndexOf("/");
  if (lastSlash >= 0 && lastSlash < trimmed.length - 1) {
    return decodeURIComponent(trimmed.slice(lastSlash + 1));
  }
  return uri;
}
