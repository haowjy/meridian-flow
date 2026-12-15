import type { AGUIEvent, Block, BlockType, JsonValue, Turn } from "@meridian/contracts/protocol";
import {
  blockContentRecord,
  EventType,
  MESSAGES_HANDED_BACK_EVENT,
  RUN_STATE_EVENT,
  readMessagesHandedBack,
  readRunStartedMeta,
  readThreadBranched,
  readTurnsForgotten,
  readWriteModeSwitched,
  THREAD_BRANCHED_EVENT,
  TURNS_FORGOTTEN_EVENT,
  WRITE_MODE_SWITCHED_EVENT,
} from "@meridian/contracts/protocol";
import {
  ASK_UPDATED_EVENT,
  isTerminalTurnStatus,
  type ThreadAsk,
  threadAskSchema,
} from "@meridian/contracts/threads";
import { askingTurnStatus } from "../asks/asks";
import { eventH, nextBlockSequence, readString, toBlockContent } from "./state-helpers";
import { type EnsureAssistantTurnOptions, switchDividerTurn } from "./turn-ops";

type CustomBlockUpsertPayload = {
  block: {
    id: string;
    turnId: string;
    responseId?: string | null;
    blockType: "custom" | "tool_result";
    sequence: number;
    content: JsonValue;
    provider?: string | null;
    status?: "complete" | "partial";
  };
};

type PositionalBlockIdentity = {
  id: string;
  turnId: string;
  sequence: number;
};

export type TurnStore = {
  turns(threadId: string): Turn[] | undefined;
  ensureAssistantTurn(threadId: string, turnId: string, opts?: EnsureAssistantTurnOptions): void;
  ensureDividerTurn(threadId: string, turn: Turn, seq: string): void;
  upsertAssistantBlock(threadId: string, turnId: string, block: Block): void;
  patchTurnStatus(
    threadId: string,
    turnId: string,
    status: Turn["status"],
    patch?: Partial<Pick<Turn, "completedAt" | "error" | "finishReason" | "metadata">>,
  ): void;
  removeTurns(threadId: string, ids: readonly string[], seq: string): void;
  markForgotten(threadId: string, ids: readonly string[], byTurnId: string, seq?: string): void;
  branchTo(threadId: string, branchParentTurnId: string | null, seq: string): void;
  receiveAsk(threadId: string, ask: ThreadAsk): void;
  bumpEventsApplied(threadId: string): number;
};

export function isDurableBlockEvent(event: AGUIEvent): boolean {
  return event.type === EventType.CUSTOM && event.name === "meridian.block.upserted";
}

export function isWellFormedDurableBlockEvent(event: AGUIEvent): boolean {
  if (!isDurableBlockEvent(event) || event.type !== EventType.CUSTOM) return false;
  return parseCustomBlockUpsertPayload(event.value) !== null;
}

function parseCustomBlockUpsertPayload(value: unknown): CustomBlockUpsertPayload | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const block = (value as Record<string, unknown>).block;
  if (!block || typeof block !== "object" || Array.isArray(block)) return null;
  const candidate = block as Record<string, unknown>;
  if (candidate.blockType !== "custom" && candidate.blockType !== "tool_result") return null;
  if (typeof candidate.id !== "string" || candidate.id.length === 0) return null;
  if (typeof candidate.turnId !== "string" || candidate.turnId.length === 0) return null;
  if (typeof candidate.sequence !== "number" || !Number.isSafeInteger(candidate.sequence)) {
    return null;
  }

  return {
    block: {
      id: candidate.id,
      turnId: candidate.turnId,
      responseId: typeof candidate.responseId === "string" ? candidate.responseId : null,
      blockType: candidate.blockType,
      sequence: candidate.sequence,
      content: toBlockContent(candidate.content as JsonValue),
      provider: typeof candidate.provider === "string" ? candidate.provider : null,
      status: candidate.status === "partial" ? "partial" : "complete",
    },
  };
}

export type TurnReducer = {
  applyEvent(threadId: string, event: AGUIEvent, seq?: string): void;
  applyDurableBlockEvent(threadId: string, event: AGUIEvent): boolean;
};

export type TurnReducerOptions = {
  store: TurnStore;
  now: () => string;
};

export function createTurnReducer(options: TurnReducerOptions): TurnReducer {
  const { store, now } = options;
  function activeAssistantTurn(store: TurnStore, threadId: string): Turn | null {
    const turns = store.turns(threadId) ?? [];
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (turn?.role === "assistant" && !isTerminalTurnStatus(turn.status)) return turn;
    }
    return null;
  }

  function turnById(store: TurnStore, threadId: string, turnId: string): Turn | null {
    return (store.turns(threadId) ?? []).find((turn) => turn.id === turnId) ?? null;
  }

  function blockById(turn: Turn, blockId: string): Block | null {
    return turn.blocks.find((block) => block.id === blockId) ?? null;
  }

  function lastBlockById(turn: Turn, blockId: string): Block | null {
    for (let i = turn.blocks.length - 1; i >= 0; i -= 1) {
      const block = turn.blocks[i];
      if (block && block.id === blockId) return block;
    }
    return null;
  }

  function lastPartialBlock(turn: Turn, blockType?: BlockType): Block | null {
    for (let index = turn.blocks.length - 1; index >= 0; index -= 1) {
      const block = turn.blocks[index];
      if (block?.status !== "partial") continue;
      if (blockType && block.blockType !== blockType) continue;
      return block;
    }
    return null;
  }

  function baseBlock(args: {
    id: string;
    turnId: string;
    blockType: BlockType;
    sequence: number;
    content: JsonValue;
    responseId?: string | null;
    textContent?: string | null;
    provider?: string | null;
    providerData?: JsonValue | null;
    status?: "complete" | "partial";
  }): Block {
    return {
      id: args.id,
      turnId: args.turnId,
      responseId: args.responseId ?? null,
      blockType: args.blockType,
      sequence: args.sequence,
      textContent: args.textContent ?? (typeof args.content === "string" ? args.content : null),
      content: args.content,
      provider: args.provider ?? null,
      providerData: args.providerData ?? null,
      executionSide: "server",
      status: args.status ?? "complete",
      collapsedContent: null,
      createdAt: now(),
    };
  }

  function textBlock(args: {
    id: string;
    turnId: string;
    sequence: number;
    blockType: "text" | "reasoning";
    text: string;
    status: "complete" | "partial";
  }): Block {
    return baseBlock({
      id: args.id,
      turnId: args.turnId,
      blockType: args.blockType,
      sequence: args.sequence,
      textContent: args.text,
      content: { text: args.text },
      status: args.status,
    });
  }

  function toolBlock(args: {
    id: string;
    turnId: string;
    sequence: number;
    toolCallId: string;
    toolName: string;
    input?: JsonValue;
    deferredTool?: string;
    status: "complete" | "partial";
    result?: JsonValue;
    message?: string | null;
    isError?: boolean;
    streamedOutput?: string | null;
    connectionCalls?: JsonValue[] | null;
    metadata?: Record<string, JsonValue> | null;
  }): Block {
    return baseBlock({
      id: args.id,
      turnId: args.turnId,
      blockType: "tool_use",
      sequence: args.sequence,
      textContent: args.message ?? null,
      content: {
        toolCallId: args.toolCallId,
        toolName: args.toolName,
        input: args.input ?? null,
        ...(args.deferredTool ? { deferredTool: args.deferredTool } : {}),
        result: args.result ?? null,
        message: typeof args.message === "string" ? args.message : null,
        isError: args.isError ?? false,
        streamedOutput: typeof args.streamedOutput === "string" ? args.streamedOutput : null,
        connectionCalls: args.connectionCalls ?? null,
        metadata: args.metadata ?? null,
      },
      provider: args.toolName,
      providerData: { tool: args.toolName },
      status: args.status,
    });
  }

  function toolIsErrorFromContent(content: Record<string, JsonValue>): boolean {
    return content.isError === true;
  }

  function preservedToolFields(content: Record<string, JsonValue>): {
    input: JsonValue;
    deferredTool: string | undefined;
    result: JsonValue;
    message: string | null;
    isError: boolean;
    streamedOutput: string | null;
    connectionCalls: JsonValue[] | null;
    metadata: Record<string, JsonValue> | null;
  } {
    return {
      input: content.input ?? null,
      deferredTool: readString(content.deferredTool),
      result: content.result ?? null,
      message: typeof content.message === "string" ? content.message : null,
      isError: toolIsErrorFromContent(content),
      streamedOutput: typeof content.streamedOutput === "string" ? content.streamedOutput : null,
      connectionCalls: Array.isArray(content.connectionCalls) ? content.connectionCalls : null,
      metadata: recordContentField(content, "metadata"),
    };
  }

  function recordContentField(
    content: Record<string, JsonValue>,
    key: string,
  ): Record<string, JsonValue> | null {
    const value = content[key];
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, JsonValue>)
      : null;
  }

  function toolResultEventResult(event: object): JsonValue {
    return ((event as Record<string, unknown>).result as JsonValue | undefined) ?? null;
  }

  function toolResultEventMetadata(event: object): Record<string, JsonValue> | null {
    const value = (event as Record<string, unknown>).metadata;
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, JsonValue>)
      : null;
  }

  function opaqueBlock(args: {
    turn: Turn;
    blockType: string;
    content: JsonValue;
    eventsApplied: number;
  }): Block {
    return baseBlock({
      id: `${args.turn.id}_${args.blockType}_${args.eventsApplied}`,
      turnId: args.turn.id,
      blockType: args.blockType as BlockType,
      sequence: nextBlockSequence(args.turn.blocks),
      content: toBlockContent(args.content),
      textContent: typeof args.content === "string" ? args.content : null,
      status: "complete",
    });
  }

  function completeBlock(store: TurnStore, threadId: string, turnId: string, block: Block): void {
    if (block.status !== "partial") return;
    store.upsertAssistantBlock(threadId, turnId, { ...block, status: "complete" });
  }

  function completePartialBlocks(store: TurnStore, threadId: string, turn: Turn): void {
    for (const block of turn.blocks) {
      completeBlock(store, threadId, turn.id, block);
    }
  }

  function parsePositionalReasoningId(value: unknown): PositionalBlockIdentity | null {
    const messageId = readString(value);
    if (!messageId) {
      warnMalformedReasoningId("missing positional messageId");
      return null;
    }

    const parts = messageId.split("::");
    if (parts.length !== 2 || !parts[0] || !/^(0|[1-9]\d*)$/.test(parts[1] ?? "")) {
      warnMalformedReasoningId(`messageId must be encoded as {turnId}::{sequence}: ${messageId}`);
      return null;
    }

    const sequence = Number(parts[1]);
    if (!Number.isSafeInteger(sequence)) {
      warnMalformedReasoningId(`sequence is not a safe integer: ${messageId}`);
      return null;
    }

    return { id: messageId, turnId: parts[0], sequence };
  }

  function parseReasoningIdentity(
    currentTurn: Turn | null,
    value: unknown,
  ): PositionalBlockIdentity | null {
    const identity = parsePositionalReasoningId(value);
    if (!identity) return null;
    if (currentTurn && currentTurn.id !== identity.turnId) {
      warnMalformedReasoningId(
        `turnId ${identity.turnId} does not match active turn ${currentTurn.id}`,
      );
      return null;
    }
    return identity;
  }

  let malformedReasoningWarned = false;
  function warnMalformedReasoningId(detail: string): void {
    if (malformedReasoningWarned) return;
    malformedReasoningWarned = true;
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`[live-turn] dropping malformed reasoning event: ${detail}`);
    }
  }

  function applyTextDelta(args: {
    store: TurnStore;
    threadId: string;
    turn: Turn;
    messageId: string;
    blockType: "text" | "reasoning";
    sequence?: number;
    delta: string;
  }): void {
    const existing = lastBlockById(args.turn, args.messageId);
    const text = `${existing?.textContent ?? ""}${args.delta}`;
    const sequence = existing?.sequence ?? args.sequence ?? nextBlockSequence(args.turn.blocks);
    args.store.upsertAssistantBlock(
      args.threadId,
      args.turn.id,
      textBlock({
        id: args.messageId,
        turnId: args.turn.id,
        sequence,
        blockType: args.blockType,
        text,
        status: "partial",
      }),
    );
  }

  function blockFromCustomUpsertPayload(payload: CustomBlockUpsertPayload): Block {
    return baseBlock({
      id: payload.block.id,
      turnId: payload.block.turnId,
      responseId: payload.block.responseId ?? null,
      blockType: payload.block.blockType,
      sequence: payload.block.sequence,
      content: payload.block.content,
      provider: payload.block.provider ?? null,
      status: payload.block.status ?? "complete",
    });
  }

  type ToolOutputDeltaPayload = {
    toolCallId: string;
    stream: "stdout" | "stderr";
    text: string;
  };

  function parseToolOutputDeltaPayload(value: unknown): ToolOutputDeltaPayload | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    const { toolCallId, stream, text } = candidate;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return null;
    if (stream !== "stdout" && stream !== "stderr") return null;
    if (typeof text !== "string") return null;
    return { toolCallId, stream, text };
  }

  function parseConnectionCallPayload(value: unknown): {
    toolCallId: string;
    sequence: number;
    id: string;
    arguments: JsonValue;
    call?: JsonValue;
  } | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const { toolCallId, sequence, id, arguments: sent, call } = value as Record<string, unknown>;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return null;
    if (typeof sequence !== "number" || typeof id !== "string") return null;
    return {
      toolCallId,
      sequence,
      id,
      arguments: (sent ?? {}) as JsonValue,
      ...(call !== undefined ? { call: call as JsonValue } : {}),
    };
  }

  type ToolResultErrorPayload = {
    toolCallId: string;
    isError: true;
  };

  function parseToolResultErrorPayload(value: unknown): ToolResultErrorPayload | null {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const candidate = value as Record<string, unknown>;
    const { toolCallId, isError } = candidate;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return null;
    if (isError !== true) return null;
    return { toolCallId, isError };
  }

  let malformedToolOutputDeltaWarned = false;
  function warnMalformedToolOutputDelta(detail: string): void {
    if (malformedToolOutputDeltaWarned) return;
    malformedToolOutputDeltaWarned = true;
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`[live-turn] dropping malformed meridian.tool.output_delta: ${detail}`);
    }
  }

  function applyCustomBlockUpsertEvent(
    store: TurnStore,
    threadId: string,
    payload: CustomBlockUpsertPayload,
  ): void {
    // Branch stream fence: ignore block upserts for turns not on the active branch.
    if (!turnById(store, threadId, payload.block.turnId)) return;
    store.upsertAssistantBlock(
      threadId,
      payload.block.turnId,
      blockFromCustomUpsertPayload(payload),
    );
  }

  function matchesPositionalTurn(messageId: unknown, turnId: string): boolean {
    if (typeof messageId !== "string") return true;
    const parts = messageId.split("::");
    if (parts.length !== 2 || !parts[0] || !/^(0|[1-9]\d*)$/.test(parts[1] ?? "")) return true;
    return parts[0] === turnId;
  }

  function readRunStartedPrevTurnId(rawEvent: unknown): string | null | undefined {
    if (!rawEvent || typeof rawEvent !== "object" || Array.isArray(rawEvent)) return undefined;
    if (!("prevTurnId" in rawEvent)) return undefined;
    const value = (rawEvent as Record<string, unknown>).prevTurnId;
    return typeof value === "string" ? value : value === null ? null : undefined;
  }

  function toolNameFromBlock(block: Block | null): string {
    const content = block ? blockContentRecord(block) : {};
    const value = content.toolName;
    return typeof value === "string" ? value : "tool";
  }

  function toolCallIdFromBlock(block: Block): string {
    const content = blockContentRecord(block);
    const value = content.toolCallId;
    if (typeof value === "string" && value.length > 0) return value;
    return block.id.startsWith("tool-") ? block.id.slice("tool-".length) : block.id;
  }

  function toolNameFromEvent(event: Record<string, unknown>): string {
    return readString(event.toolCallName) ?? readString(event.toolName) ?? "tool";
  }

  function applyDurableBlockEvent(threadId: string, event: AGUIEvent): boolean {
    if (!isDurableBlockEvent(event) || (eventH(event) && event.threadId !== threadId)) return false;
    if (event.type !== EventType.CUSTOM) return false;
    const payload = parseCustomBlockUpsertPayload(event.value);
    if (!payload) return false;
    applyCustomBlockUpsertEvent(store, threadId, payload);
    return true;
  }

  function applyEvent(threadId: string, event: AGUIEvent, seq?: string): void {
    if (eventH(event) && event.threadId !== threadId) return;

    if (isDurableBlockEvent(event)) {
      applyDurableBlockEvent(threadId, event);
      return;
    }

    const eventsApplied = store.bumpEventsApplied(threadId);

    switch (event.type) {
      case EventType.RUN_STARTED: {
        const prevTurnId = readRunStartedPrevTurnId(event.rawEvent);
        if (prevTurnId !== undefined) {
          const existing = store.turns(threadId) ?? [];
          const anchored =
            prevTurnId === null
              ? existing.length === 0
              : existing.some((turn) => turn.id === prevTurnId);
          if (!anchored) return;
        }
        store.ensureAssistantTurn(threadId, event.runId, {
          createdAt: now(),
          ...readRunStartedMeta(event.rawEvent),
          ...(prevTurnId !== undefined ? { prevTurnId } : {}),
        });
        return;
      }

      case EventType.TEXT_MESSAGE_START: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn || !matchesPositionalTurn(event.messageId, turn.id)) return;
        completePartialBlocks(store, threadId, turn);
        const refreshedTurn = turnById(store, threadId, turn.id) ?? turn;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          textBlock({
            id: event.messageId,
            turnId: turn.id,
            sequence: nextBlockSequence(refreshedTurn.blocks),
            blockType: "text",
            text: "",
            status: "partial",
          }),
        );
        return;
      }

      case EventType.TEXT_MESSAGE_CONTENT: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn || !matchesPositionalTurn(event.messageId, turn.id)) return;
        applyTextDelta({
          store,
          threadId,
          turn,
          messageId: event.messageId,
          blockType: "text",
          delta: event.delta,
        });
        return;
      }

      case EventType.TEXT_MESSAGE_CHUNK: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn || !matchesPositionalTurn(event.messageId, turn.id)) return;
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (!delta) return;
        const fallbackBlock = lastPartialBlock(turn, "text");
        const messageId = event.messageId ?? fallbackBlock?.id ?? `text_${eventsApplied}`;
        applyTextDelta({ store, threadId, turn, messageId, blockType: "text", delta });
        return;
      }

      case EventType.TEXT_MESSAGE_END: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn || !matchesPositionalTurn(event.messageId, turn.id)) return;
        const block = lastBlockById(turn, event.messageId) ?? lastPartialBlock(turn, "text");
        if (block) completeBlock(store, threadId, turn.id, block);
        return;
      }

      case EventType.REASONING_MESSAGE_START: {
        const currentTurn = activeAssistantTurn(store, threadId);
        const identity = parseReasoningIdentity(
          currentTurn,
          (event as Record<string, unknown>).messageId,
        );
        if (!identity) return;
        const turn = turnById(store, threadId, identity.turnId);
        if (turn?.role !== "assistant" || isTerminalTurnStatus(turn.status)) return;
        completePartialBlocks(store, threadId, turn);
        store.upsertAssistantBlock(
          threadId,
          identity.turnId,
          textBlock({
            id: identity.id,
            turnId: identity.turnId,
            sequence: identity.sequence,
            blockType: "reasoning",
            text: "",
            status: "partial",
          }),
        );
        return;
      }

      case EventType.REASONING_MESSAGE_CONTENT: {
        const currentTurn = activeAssistantTurn(store, threadId);
        const identity = parseReasoningIdentity(
          currentTurn,
          (event as Record<string, unknown>).messageId,
        );
        if (!identity) return;
        const turn = turnById(store, threadId, identity.turnId);
        if (turn?.role !== "assistant" || isTerminalTurnStatus(turn.status)) return;
        applyTextDelta({
          store,
          threadId,
          turn,
          messageId: identity.id,
          sequence: identity.sequence,
          blockType: "reasoning",
          delta: readString((event as Record<string, unknown>).delta) ?? "",
        });
        return;
      }

      case EventType.REASONING_MESSAGE_CHUNK: {
        const currentTurn = activeAssistantTurn(store, threadId);
        const identity = parseReasoningIdentity(currentTurn, event.messageId);
        if (!identity) return;
        const delta = typeof event.delta === "string" ? event.delta : "";
        if (!delta) return;
        const turn = turnById(store, threadId, identity.turnId);
        if (turn?.role !== "assistant" || isTerminalTurnStatus(turn.status)) return;
        applyTextDelta({
          store,
          threadId,
          turn,
          messageId: identity.id,
          sequence: identity.sequence,
          blockType: "reasoning",
          delta,
        });
        return;
      }

      case EventType.REASONING_MESSAGE_END: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const identity = parseReasoningIdentity(turn, (event as Record<string, unknown>).messageId);
        const block = identity ? blockById(turn, identity.id) : lastPartialBlock(turn, "reasoning");
        if (block) completeBlock(store, threadId, turn.id, block);
        return;
      }

      case EventType.TOOL_CALL_START: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const existingTool = blockById(turn, `tool-${event.toolCallId}`);
        const content = existingTool ? blockContentRecord(existingTool) : {};
        completePartialBlocks(store, threadId, turn);
        const refreshedTurn = turnById(store, threadId, turn.id) ?? turn;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          toolBlock({
            id: `tool-${event.toolCallId}`,
            turnId: turn.id,
            sequence: existingTool?.sequence ?? nextBlockSequence(refreshedTurn.blocks),
            toolCallId: event.toolCallId,
            toolName: event.toolCallName,
            ...preservedToolFields(content),
            status: "partial",
          }),
        );
        return;
      }

      case EventType.TOOL_CALL_ARGS: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const existingTool = blockById(turn, `tool-${event.toolCallId}`);
        const content = existingTool ? blockContentRecord(existingTool) : {};
        const existingInput = typeof content.input === "string" ? content.input : "";
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          toolBlock({
            id: `tool-${event.toolCallId}`,
            turnId: turn.id,
            sequence: existingTool?.sequence ?? nextBlockSequence(turn.blocks),
            toolCallId: event.toolCallId,
            toolName: existingTool ? toolNameFromBlock(existingTool) : toolNameFromEvent(event),
            ...preservedToolFields(content),
            input: `${existingInput}${event.delta}`,
            status: "partial",
          }),
        );
        return;
      }

      case EventType.ACTIVITY_SNAPSHOT:
      case EventType.ACTIVITY_DELTA: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const content =
          event.type === EventType.ACTIVITY_SNAPSHOT
            ? ((event.content as JsonValue) ?? null)
            : ({
                patch: (event as Record<string, unknown>).patch ?? null,
                delta: (event as Record<string, unknown>).delta ?? null,
              } as JsonValue);

        if (event.activityType === "tool.executing") {
          const block = blockById(turn, `tool-${event.messageId}`);
          const deferredTool =
            content && typeof content === "object" && !Array.isArray(content)
              ? readString(content.deferredTool)
              : null;
          if (block?.blockType === "tool_use" && deferredTool) {
            store.upsertAssistantBlock(threadId, turn.id, {
              ...block,
              content: { ...blockContentRecord(block), deferredTool },
            });
            return;
          }
        }

        if (event.activityType === "tool.progress") {
          const existingTool = event.messageId ? blockById(turn, `tool-${event.messageId}`) : null;
          if (existingTool?.blockType === "tool_use") {
            const existingContent = blockContentRecord(existingTool);
            const progress =
              content && typeof content === "object" && !Array.isArray(content)
                ? (content as Record<string, JsonValue>)
                : {};
            const message =
              typeof progress.message === "string"
                ? progress.message
                : typeof existingContent.message === "string"
                  ? existingContent.message
                  : null;
            store.upsertAssistantBlock(
              threadId,
              turn.id,
              toolBlock({
                id: existingTool.id,
                turnId: turn.id,
                sequence: existingTool.sequence,
                toolCallId: toolCallIdFromBlock(existingTool),
                toolName: toolNameFromBlock(existingTool),
                ...preservedToolFields(existingContent),
                status: "partial",
                message,
              }),
            );
            return;
          }
        }

        store.upsertAssistantBlock(
          threadId,
          turn.id,
          opaqueBlock({
            turn,
            blockType: "activity",
            content: {
              activityType: event.activityType,
              content,
            },
            eventsApplied,
          }),
        );
        return;
      }

      case EventType.TOOL_CALL_END: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const existingTool = blockById(turn, `tool-${event.toolCallId}`);
        if (!existingTool) return;
        const content = blockContentRecord(existingTool);
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          toolBlock({
            id: existingTool.id,
            turnId: turn.id,
            sequence: existingTool.sequence,
            toolCallId: event.toolCallId,
            toolName: toolNameFromBlock(existingTool),
            ...preservedToolFields(content),
            status: "complete",
          }),
        );
        return;
      }

      case EventType.TOOL_CALL_RESULT: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        const existingTool = blockById(turn, `tool-${event.toolCallId}`);
        const content = existingTool ? blockContentRecord(existingTool) : {};
        const resultMetadata = toolResultEventMetadata(event);
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          toolBlock({
            id: `tool-${event.toolCallId}`,
            turnId: turn.id,
            sequence: existingTool?.sequence ?? nextBlockSequence(turn.blocks),
            toolCallId: event.toolCallId,
            toolName: toolNameFromBlock(existingTool),
            ...preservedToolFields(content),
            status: "complete",
            result: toolResultEventResult(event),
            isError: toolIsErrorFromContent(content),
            ...(resultMetadata ? { metadata: resultMetadata } : {}),
          }),
        );
        return;
      }

      case EventType.STATE_SNAPSHOT: {
        const snapshot = event.snapshot as Record<string, unknown>;
        const runningTurnId =
          typeof snapshot.runningTurnId === "string" ? snapshot.runningTurnId : null;
        const turn = runningTurnId
          ? turnById(store, threadId, runningTurnId)
          : activeAssistantTurn(store, threadId);
        if (!turn) return;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          opaqueBlock({
            turn,
            blockType: "state_snapshot",
            content: event.snapshot as JsonValue,
            eventsApplied,
          }),
        );
        if (snapshot.status === "streaming") {
          store.patchTurnStatus(threadId, turn.id, "streaming");
        }
        return;
      }

      case EventType.STATE_DELTA: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          opaqueBlock({
            turn,
            blockType: "state_delta",
            content: { delta: event.delta as JsonValue },
            eventsApplied,
          }),
        );
        return;
      }

      case EventType.CUSTOM: {
        if (event.name === "meridian.tool.output_delta") {
          const payload = parseToolOutputDeltaPayload(event.value);
          if (!payload) {
            warnMalformedToolOutputDelta(`value=${typeof event.value}`);
            return;
          }
          const turn = activeAssistantTurn(store, threadId);
          if (!turn) return;
          // Output deltas can arrive before TOOL_CALL_START; drop them quietly until a host tool block exists
          const existingTool = blockById(turn, `tool-${payload.toolCallId}`);
          if (existingTool?.blockType !== "tool_use") return;
          const content = blockContentRecord(existingTool);
          const prior = typeof content.streamedOutput === "string" ? content.streamedOutput : "";
          const nextBuffer = `${prior}${payload.text}`;
          store.upsertAssistantBlock(
            threadId,
            turn.id,
            toolBlock({
              id: existingTool.id,
              turnId: turn.id,
              sequence: existingTool.sequence,
              toolCallId: toolCallIdFromBlock(existingTool),
              toolName: toolNameFromBlock(existingTool),
              ...preservedToolFields(content),
              streamedOutput: nextBuffer,
              status: existingTool.status === "complete" ? "complete" : "partial",
            }),
          );
          return;
        }
        if (event.name === "meridian.tool.connection_call") {
          const payload = parseConnectionCallPayload(event.value);
          if (!payload) return;
          const turn = activeAssistantTurn(store, threadId);
          if (!turn) return;
          const existingTool = turn.blocks.find(
            (block) =>
              block.blockType === "tool_use" && toolCallIdFromBlock(block) === payload.toolCallId,
          );
          if (existingTool?.blockType !== "tool_use") return;
          const content = blockContentRecord(existingTool);
          const prior = preservedToolFields(content).connectionCalls ?? [];
          const { toolCallId: _toolCallId, ...entry } = payload;
          store.upsertAssistantBlock(
            threadId,
            turn.id,
            toolBlock({
              id: existingTool.id,
              turnId: turn.id,
              sequence: existingTool.sequence,
              toolCallId: toolCallIdFromBlock(existingTool),
              toolName: toolNameFromBlock(existingTool),
              ...preservedToolFields(content),
              connectionCalls: [
                ...prior.filter(
                  (call) => (call as { sequence?: unknown }).sequence !== entry.sequence,
                ),
                entry as unknown as JsonValue,
              ].sort(
                (a, b) =>
                  (a as { sequence: number }).sequence - (b as { sequence: number }).sequence,
              ),
              status: existingTool.status === "complete" ? "complete" : "partial",
            }),
          );
          return;
        }
        if (event.name === "meridian.tool.result_error") {
          const payload = parseToolResultErrorPayload(event.value);
          if (!payload) return;
          const turn = activeAssistantTurn(store, threadId);
          if (!turn) return;
          const existingTool = blockById(turn, `tool-${payload.toolCallId}`);
          if (existingTool?.blockType !== "tool_use") return;
          const content = blockContentRecord(existingTool);
          store.upsertAssistantBlock(
            threadId,
            turn.id,
            toolBlock({
              id: existingTool.id,
              turnId: turn.id,
              sequence: existingTool.sequence,
              toolCallId: toolCallIdFromBlock(existingTool),
              toolName: toolNameFromBlock(existingTool),
              ...preservedToolFields(content),
              isError: true,
              status: existingTool.status === "complete" ? "complete" : "partial",
            }),
          );
          return;
        }
        if (event.name === "meridian.usage" || event.name === "meridian.permission.denied") return;
        if (event.name === "meridian.subagent.activity" || event.name === "meridian.agent.spawn")
          return;
        if (event.name === MESSAGES_HANDED_BACK_EVENT) {
          const handedBack = readMessagesHandedBack(event.value);
          if (handedBack) store.removeTurns(threadId, handedBack.userTurnIds, seq ?? "0");
          return;
        }
        if (event.name === ASK_UPDATED_EVENT) {
          const parsed = threadAskSchema.safeParse(event.value);
          if (!parsed.success) {
            console.warn(`[live-turn] dropping malformed ${ASK_UPDATED_EVENT}`);
            return;
          }
          const ask = parsed.data;
          store.receiveAsk(threadId, ask);
          const next = askingTurnStatus(ask);
          const turn = turnById(store, threadId, ask.turnId);
          if (next && turn && turn.status !== next.status && next.from.includes(turn.status))
            store.patchTurnStatus(threadId, turn.id, next.status, {
              completedAt: turn.completedAt ?? now(),
            });
          return;
        }
        if (event.name === THREAD_BRANCHED_EVENT) {
          const branched = readThreadBranched(event.value);
          if (branched) store.branchTo(threadId, branched.branchParentTurnId, seq ?? "0");
          return;
        }
        if (event.name === TURNS_FORGOTTEN_EVENT) {
          const forgotten = readTurnsForgotten(event.value);
          if (forgotten)
            store.markForgotten(threadId, forgotten.turnIds, forgotten.byTurnId, seq ?? "0");
          return;
        }
        if (event.name === WRITE_MODE_SWITCHED_EVENT) {
          const switched = readWriteModeSwitched(event.value);
          if (switched)
            store.ensureDividerTurn(
              threadId,
              switchDividerTurn(threadId, switched, now()),
              seq ?? "0",
            );
          return;
        }
        if (event.name === RUN_STATE_EVENT) {
          return;
        }
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          opaqueBlock({
            turn,
            blockType: "custom",
            content: { name: event.name, value: event.value as JsonValue },
            eventsApplied,
          }),
        );
        return;
      }

      case EventType.RAW: {
        const turn = activeAssistantTurn(store, threadId);
        if (!turn) return;
        store.upsertAssistantBlock(
          threadId,
          turn.id,
          opaqueBlock({
            turn,
            blockType: "raw",
            content: { event: event.event as JsonValue },
            eventsApplied,
          }),
        );
        return;
      }

      case EventType.RUN_FINISHED: {
        const turn = event.runId
          ? turnById(store, threadId, event.runId)
          : activeAssistantTurn(store, threadId);
        if (!turn) return;
        completePartialBlocks(store, threadId, turn);
        const stopReason =
          event.result &&
          typeof event.result === "object" &&
          "stopReason" in event.result &&
          event.result.stopReason === "user_cancelled";
        const awaitingAnswer =
          event.result &&
          typeof event.result === "object" &&
          "turnStatus" in event.result &&
          event.result.turnStatus === "awaiting_answer";
        store.patchTurnStatus(
          threadId,
          turn.id,
          stopReason ? "cancelled" : awaitingAnswer ? "awaiting_answer" : "complete",
          {
            completedAt: now(),
            finishReason: stopReason ? "stop_sequence" : "end_turn",
          },
        );
        return;
      }

      case EventType.RUN_ERROR: {
        const rawEvent =
          event.rawEvent && typeof event.rawEvent === "object" && !Array.isArray(event.rawEvent)
            ? (event.rawEvent as Record<string, unknown>)
            : null;
        const targetTurnId =
          rawEvent && typeof rawEvent.turnId === "string" ? rawEvent.turnId : null;
        const rawMetadata = rawEvent?.metadata;
        const metadata =
          rawMetadata && typeof rawMetadata === "object" && !Array.isArray(rawMetadata)
            ? (rawMetadata as Turn["metadata"])
            : undefined;
        const turn = targetTurnId
          ? turnById(store, threadId, targetTurnId)
          : activeAssistantTurn(store, threadId);
        if (!turn) return;
        store.patchTurnStatus(threadId, turn.id, "error", {
          completedAt: now(),
          error: event.message,
          finishReason: "error",
          ...(metadata !== undefined ? { metadata } : {}),
        });
        return;
      }

      default:
        return;
    }
  }

  return {
    applyEvent,
    applyDurableBlockEvent,
  };
}
