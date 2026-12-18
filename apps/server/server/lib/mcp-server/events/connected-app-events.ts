import type { ThreadId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { ProtocolError, type Server } from "@modelcontextprotocol/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ConnectedAppStore, EventSubscriptionStore } from "../../../domains/mcp/index.js";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../../domains/observability/index.js";
import type { ClientWaker } from "../../../domains/runtime/index.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { Authorized } from "../auth.js";
import {
  chatArguments,
  INBOX_EVENT_NAME,
  INBOX_EVENT_TYPE,
  type WaitingReader,
} from "./inbox-event.js";
import { createPushStreams } from "./push-streams.js";
import { createWebhooks } from "./webhooks.js";

type ConnectedAppAuth = Extract<Authorized, { kind: "connectedApp" }>;
export type ChatResolution = { ok: true; threadId: ThreadId } | { ok: false; message: string };

// A wake reaches the process holding a push stream through Postgres, like thread events.
const CHANNEL = "connected_app_inbox";

/** Advertised both ways: the final Events extension key, and ChatGPT's `events` capability. */
export const EVENTS_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/events": {} },
  events: {},
};

export interface ConnectedAppEvents {
  clientWaker: ClientWaker;
  register(
    server: Server,
    auth: ConnectedAppAuth,
    resolveChat: (chat: string) => Promise<ChatResolution>,
  ): void;
  listen(): Promise<{ unlisten: () => Promise<void> }>;
  sweep(): Promise<number>;
  closeStreams(): void;
}

const StreamParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  cursor: z.string().nullable().optional(),
  heartbeatMs: z.number().optional(),
});
const SubscribeParams = z.looseObject({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.looseObject({
    mode: z.string().optional(),
    url: z.string(),
    secret: z.string().optional(),
  }),
  cursor: z.string().nullable().optional(),
  ttlMs: z.number().nullable().optional(),
});

export function createConnectedAppEvents(deps: {
  db: Database;
  store: EventSubscriptionStore;
  connectedApps: Pick<ConnectedAppStore, "isGrantActive">;
  selectPending: WaitingReader;
  eventSink: EventSink;
  track: (work: Promise<unknown>, name: string) => void;
  allowLoopbackCallbacks: boolean;
}): ConnectedAppEvents {
  const push = createPushStreams({ selectPending: deps.selectPending, eventSink: deps.eventSink });
  const webhooks = createWebhooks(deps);

  async function resolved(resolveChat: (chat: string) => Promise<ChatResolution>, chat: unknown) {
    const handle = typeof chat === "string" ? chat.trim() : "";
    if (!handle)
      throw new ProtocolError(
        -32602,
        'arguments takes one field, chat: the handle from space(command: "open").',
      );
    const resolution = await resolveChat(handle);
    if (!resolution.ok) throw new ProtocolError(-32602, resolution.message);
    return { chat: handle, threadId: resolution.threadId };
  }

  return {
    clientWaker: {
      async wake(threadId) {
        await currentDrizzleDb(deps.db).execute(sql`select pg_notify(${CHANNEL}, ${threadId})`);
        await webhooks.ring(threadId);
      },
    },

    register(server, auth, resolveChat) {
      server.setRequestHandler("events/list", { params: z.looseObject({}) }, async () => ({
        resultType: "complete",
        events: [INBOX_EVENT_TYPE],
      }));
      server.setRequestHandler("events/stream", { params: StreamParams }, async (params, ctx) => {
        if (params.name !== INBOX_EVENT_NAME)
          throw new ProtocolError(-32023, `Unknown event: ${params.name}.`);
        const { chat, threadId } = await resolved(
          resolveChat,
          chatArguments(params.arguments).chat,
        );
        return push.serve({
          threadId,
          chat,
          cursor: params.cursor,
          heartbeatMs: params.heartbeatMs,
          subscriptionId: ctx.mcpReq.id,
          signal: ctx.mcpReq.signal,
          notify: (method, notificationParams) =>
            ctx.mcpReq.notify({ method, params: notificationParams }),
          grantActive: () => deps.connectedApps.isGrantActive(auth.connectedAppId, auth.grantSid),
        });
      });
      server.setRequestHandler("events/subscribe", { params: SubscribeParams }, (params) =>
        webhooks.subscribe(auth, params, (chat) => resolved(resolveChat, chat)),
      );
      server.setRequestHandler(
        "events/unsubscribe",
        { params: SubscribeParams.omit({ cursor: true, ttlMs: true }) },
        async (params) => {
          await webhooks.unsubscribe(auth, params);
          return { resultType: "complete" };
        },
      );
    },

    listen() {
      return deps.db.listen(CHANNEL, (threadId) => {
        try {
          push.ring(threadId as ThreadId);
        } catch (cause) {
          emitEvent(deps.eventSink, {
            level: "error",
            source: "mcp.events",
            name: "notification.failed",
            payload: { notification: threadId, ...unknownToEventPayload(cause) },
          });
        }
      });
    },

    sweep: () => webhooks.sweep(),
    closeStreams: () => push.closeAll(),
  };
}
