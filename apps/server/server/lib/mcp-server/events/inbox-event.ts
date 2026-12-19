import type { ThreadId } from "@meridian/contracts/runtime";
import { ProtocolError } from "@modelcontextprotocol/server";
import { type InboxMessage, inboxSender } from "../../../domains/runtime/index.js";

export const INBOX_EVENT_NAME = "flow.chat.inbox";
export const SUBSCRIPTION_ID_META = "io.modelcontextprotocol/subscriptionId";

/** The one event type Flow offers: a doorbell for one connected-app chat. */
export const INBOX_EVENT_TYPE = {
  name: INBOX_EVENT_NAME,
  title: "Flow chat inbox",
  description:
    "Fires when a message, a subagent's report or a message from the writer is waiting for this Flow chat. The event carries only who it is from; the item itself arrives in a <system_update> on your next Flow tool call on this chat, so make one (any read, such as `ls`) to receive it.",
  delivery: ["push", "webhook"],
  inputSchema: {
    type: "object",
    properties: {
      chat: {
        type: "string",
        description: 'The chat ID from space(command: "open"), e.g. "ashen-vale/c14".',
      },
    },
    required: ["chat"],
    additionalProperties: false,
  },
  payloadSchema: {
    type: "object",
    properties: {
      chat: { type: "string", description: "The chat the item waits in." },
      from: { type: "string", description: "Who sent it." },
      summary: { type: "string" },
    },
    required: ["chat", "from", "summary"],
  },
} as const;

export interface InboxOccurrence {
  eventId: string;
  name: typeof INBOX_EVENT_NAME;
  timestamp: string;
  data: { chat: string; from: string; summary: string };
  cursor: string;
}

/** Never the message body: bodies are delivered by the chat's next tool call. */
export function inboxOccurrence(
  chat: string,
  message: InboxMessage,
  renamedSlugNote: string | null = null,
): InboxOccurrence {
  const from = inboxSender(message);
  const summary = renamedSlugNote
    ? `A message from ${from} is waiting in chat ${chat}. ${renamedSlugNote}`
    : `A message from ${from} is waiting in chat ${chat}.`;
  return {
    eventId: message.id,
    name: INBOX_EVENT_NAME,
    timestamp: new Date(message.enqueuedAt).toISOString(),
    data: { chat, from, summary },
    cursor: String(message.seq),
  };
}

export type WaitingReader = (threadId: ThreadId) => Promise<InboxMessage[]>;

/** Messages waiting for the chat's next call, after the watermark, in inbox order. */
export async function waitingAfter(
  selectPending: WaitingReader,
  threadId: ThreadId,
  afterSeq: number,
): Promise<InboxMessage[]> {
  const pending = await selectPending(threadId);
  return pending.filter((message) => message.intent === "message" && message.seq > afterSeq);
}

/** A cursor Flow issued is an inbox `seq`; anything else starts from the beginning of what waits. */
export function parseCursor(cursor: unknown): number {
  if (typeof cursor !== "string" || !/^\d+$/.test(cursor)) return 0;
  return Number(cursor);
}

/** Validates `arguments` against `INBOX_EVENT_TYPE.inputSchema` (`{ chat }`, no extra keys). */
export function chatArguments(args: Record<string, unknown> | undefined): { chat: string } {
  const chat = typeof args?.chat === "string" ? args.chat.trim() : "";
  if (!chat || Object.keys(args ?? {}).some((key) => key !== "chat"))
    throw new ProtocolError(
      -32602,
      'arguments takes one field, chat: the chat ID from space(command: "open").',
    );
  return { chat };
}
