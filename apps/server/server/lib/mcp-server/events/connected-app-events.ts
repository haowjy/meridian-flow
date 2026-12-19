import { formatChatHandle, parseChatHandle } from "@meridian/contracts/handles";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { ThreadId, UserId } from "@meridian/contracts/runtime";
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
import type { SpaceSlugs } from "../../../domains/projects/index.js";
import type { ClientWaker } from "../../../domains/runtime/index.js";
import type { ThreadRepository } from "../../../domains/threads/ports/index.js";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { Authorized } from "../auth.js";
import { findChatByHandle, UNKNOWN_CHAT } from "../space-handles.js";
import {
  chatArguments,
  INBOX_EVENT_NAME,
  INBOX_EVENT_TYPE,
  type WaitingReader,
} from "./inbox-event.js";
import { createPushStreams } from "./push-streams.js";
import { createWebhooks } from "./webhooks.js";

type ConnectedAppAuth = Extract<Authorized, { kind: "connectedApp" }>;

// A wake reaches the process holding a push stream through Postgres, like thread events.
const CHANNEL = "connected_app_inbox";

/** Advertised both ways: the final Events extension key, and ChatGPT's `events` capability. */
export const EVENTS_CAPABILITIES = {
  extensions: { "io.modelcontextprotocol/events": {} },
  events: {},
};

export interface ConnectedAppEvents {
  clientWaker: ClientWaker;
  register(server: Server, auth: ConnectedAppAuth): void;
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
  threads: Pick<ThreadRepository, "findConnectedAppChat">;
  spaceSlugs: Pick<SpaceSlugs, "resolve">;
  selectPending: WaitingReader;
  eventSink: EventSink;
  track: (work: Promise<unknown>, name: string) => void;
  allowLoopbackCallbacks: boolean;
}): ConnectedAppEvents {
  /**
   * Who may be told about a chat, checked when subscribing and before every send in both modes:
   * the grant still holds, and the handle still names the same chat the user may read.
   */
  async function allowed(target: {
    connectedAppId: ConnectedAppId;
    grantSid: string | null;
    userId: UserId;
    chat: string;
    threadId: ThreadId;
  }): Promise<{ renamedSlugNote: string | null } | null> {
    if (!(await deps.connectedApps.isGrantActive(target.connectedAppId, target.grantSid)))
      return null;
    const found = await findChatByHandle(deps, target.userId, target.chat);
    if (found?.thread.id !== target.threadId) return null;
    return { renamedSlugNote: found.renamedSlugNote };
  }

  const push = createPushStreams({ selectPending: deps.selectPending, eventSink: deps.eventSink });
  const webhooks = createWebhooks({
    ...deps,
    allowed: (subscription) =>
      allowed({ ...subscription, chat: String(subscription.arguments.chat ?? "") }),
  });

  async function resolved(auth: ConnectedAppAuth, chat: unknown) {
    if (typeof chat !== "string" || !chat.trim())
      throw new ProtocolError(
        -32602,
        'arguments takes one field, chat: the chat ID from space(command: "open").',
      );
    const handle = parseChatHandle(chat);
    const found = handle && (await findChatByHandle(deps, auth.userId, chat));
    if (!handle || !found) throw new ProtocolError(-32602, UNKNOWN_CHAT);
    return { chat: formatChatHandle(handle), threadId: found.thread.id };
  }

  return {
    clientWaker: {
      async wake(threadId) {
        await currentDrizzleDb(deps.db).execute(sql`select pg_notify(${CHANNEL}, ${threadId})`);
        await webhooks.ring(threadId);
      },
    },

    register(server, auth) {
      server.setRequestHandler("events/list", { params: z.looseObject({}) }, async () => ({
        resultType: "complete",
        events: [INBOX_EVENT_TYPE],
      }));
      server.setRequestHandler("events/stream", { params: StreamParams }, async (params, ctx) => {
        if (params.name !== INBOX_EVENT_NAME)
          throw new ProtocolError(-32023, `Unknown event: ${params.name}.`);
        const { chat, threadId } = await resolved(auth, chatArguments(params.arguments).chat);
        return push.serve({
          threadId,
          chat,
          cursor: params.cursor,
          heartbeatMs: params.heartbeatMs,
          subscriptionId: ctx.mcpReq.id,
          signal: ctx.mcpReq.signal,
          notify: (method, notificationParams) =>
            ctx.mcpReq.notify({ method, params: notificationParams }),
          allowed: () => allowed({ ...auth, chat, threadId }),
        });
      });
      server.setRequestHandler("events/subscribe", { params: SubscribeParams }, (params) =>
        webhooks.subscribe(auth, params, (chat) => resolved(auth, chat)),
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
