import type { ThreadId } from "@meridian/contracts/runtime";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../../domains/observability/index.js";
import {
  inboxOccurrence,
  parseCursor,
  SUBSCRIPTION_ID_META,
  type WaitingReader,
  waitingAfter,
} from "./inbox-event.js";

// Fly's proxy and Cloudflare close a connection after 60–100 s with no bytes; the app's own event
// stream holds at 25 s through the same path.
const MAX_HEARTBEAT_MS = 25_000;
const MIN_HEARTBEAT_MS = 5_000;

export interface PushStreamRequest {
  threadId: ThreadId;
  chat: string;
  cursor: unknown;
  heartbeatMs: unknown;
  /** The JSON-RPC id of the `events/stream` request; clients drop frames without it. */
  subscriptionId: string | number;
  signal: AbortSignal;
  notify(method: string, params: Record<string, unknown>): Promise<void>;
  /** Whether the stream may still be told about its chat; checked before every send. */
  allowed(): Promise<{ renamedSlugNote: string | null } | null>;
}

export interface PushStreams {
  /** Serves one `events/stream` request until the client leaves, the grant ends, or Flow stops. */
  serve(request: PushStreamRequest): Promise<Record<string, unknown>>;
  /** Sends what now waits on this chat to every stream this process holds for it. */
  ring(threadId: ThreadId): void;
  /** Ends every stream so clients reconnect to a process that is staying up. */
  closeAll(): void;
}

export function createPushStreams(deps: {
  selectPending: WaitingReader;
  eventSink: EventSink;
}): PushStreams {
  const streams = new Map<ThreadId, Set<{ ring(): void; end(): void }>>();

  async function serve(request: PushStreamRequest): Promise<Record<string, unknown>> {
    const meta = { [SUBSCRIPTION_ID_META]: request.subscriptionId };
    if (request.signal.aborted) return { resultType: "complete", _meta: meta };
    const heartbeatMs =
      typeof request.heartbeatMs === "number" && Number.isFinite(request.heartbeatMs)
        ? Math.min(MAX_HEARTBEAT_MS, Math.max(MIN_HEARTBEAT_MS, request.heartbeatMs))
        : MAX_HEARTBEAT_MS;
    const send = (method: string, params: Record<string, unknown>) =>
      request.notify(`notifications/events/${method}`, { ...params, _meta: meta });
    let rungThrough = parseCursor(request.cursor);
    // Rings and heartbeats run one at a time, so a seq is sent once per stream.
    let queue = Promise.resolve();
    let ended = false;
    let heartbeat: ReturnType<typeof setTimeout> | undefined;
    let finish: () => void = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const end = () => {
      if (ended) return;
      ended = true;
      if (heartbeat) clearTimeout(heartbeat);
      heartbeat = undefined;
      request.signal.removeEventListener("abort", end);
      streams.get(request.threadId)?.delete(stream);
      if (streams.get(request.threadId)?.size === 0) streams.delete(request.threadId);
      finish();
    };
    const step = (work: () => Promise<void>) => {
      queue = queue
        .then(() => (ended ? undefined : work()))
        .catch((error) => {
          if (!ended && !request.signal.aborted)
            emitEvent(deps.eventSink, {
              level: "warn",
              source: "mcp.events",
              name: "push_stream.failed",
              correlation: { threadId: request.threadId },
              payload: unknownToEventPayload(error),
            });
          end();
        });
    };
    const checkAllowed = async () => {
      const access = await request.allowed();
      if (access) return access;
      await send("terminated", {
        error: { code: -32024, message: "This chat is no longer reachable from Meridian Flow." },
      });
      end();
      return null;
    };
    const ringNow = async () => {
      for (const message of await waitingAfter(deps.selectPending, request.threadId, rungThrough)) {
        const access = await checkAllowed();
        if (!access) return;
        await send("event", { ...inboxOccurrence(request.chat, message, access.renamedSlugNote) });
        rungThrough = message.seq;
      }
    };
    const stream = {
      ring: () => step(ringNow),
      end,
    };
    // Each heartbeat also re-reads the inbox, so a ring lost between processes arrives within one
    // interval, and re-checks access, so a disconnect or a lost chat ends the stream. Re-armed
    // after each heartbeat finishes so a slow DB or SSE write cannot queue unbounded ticks.
    const scheduleHeartbeat = () => {
      if (ended) return;
      heartbeat = setTimeout(() => {
        heartbeat = undefined;
        step(async () => {
          if (!(await checkAllowed())) return;
          await ringNow();
          if (ended) return;
          await send("heartbeat", { cursor: String(rungThrough) });
          scheduleHeartbeat();
        });
      }, heartbeatMs);
      heartbeat.unref?.();
    };
    request.signal.addEventListener("abort", end);

    let threadStreams = streams.get(request.threadId);
    if (!threadStreams) {
      threadStreams = new Set();
      streams.set(request.threadId, threadStreams);
    }
    threadStreams.add(stream);
    // A new or reconnected stream rings for everything still waiting past its cursor.
    step(() => send("active", { cursor: String(rungThrough), truncated: false, heartbeatMs }));
    stream.ring();
    scheduleHeartbeat();

    await finished;
    return { resultType: "complete", _meta: meta };
  }

  return {
    serve,
    ring(threadId) {
      for (const stream of streams.get(threadId) ?? []) stream.ring();
    },
    closeAll() {
      for (const threadStreams of [...streams.values()])
        for (const stream of [...threadStreams]) stream.end();
    },
  };
}
