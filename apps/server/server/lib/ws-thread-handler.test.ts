import {
  EventType,
  type ThreadLiveState,
  type WsServerMessage,
} from "@meridian/contracts/protocol";
import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import { describe, expect, it } from "vitest";
import { createLocalFileAccessChanges } from "../domains/file-policy/index.js";
import { createNoopEventSink } from "../domains/observability/index.js";
import {
  type SequencedEventInternal,
  ThreadEventReplayGapError,
} from "../domains/threads/thread-event-hub.js";
import { throwHttpInterrupt } from "../shared/interrupt-boundary.js";
import { EMPTY_RUN_STATE } from "../test-support/run-state.js";
import type { AppServices } from "./app.js";
import { createThreadWebSocketSession, type WsPeer } from "./ws-thread-handler.js";

const THREAD_ID = "00000000-0000-4000-8000-000000000901" as ThreadId;
const USER_ID = "user-1" as UserId;
const UNDELIVERED_HEAD = 23_081_000n;

const LIVE_STATE: ThreadLiveState = {
  threadId: THREAD_ID,
  status: { kind: "asleep" as const },
  activity: { children: [] },
  runState: EMPTY_RUN_STATE,
};

function createDelayedDeliveryHarness(
  catchup: SequencedEventInternal[] = [],
  liveState = LIVE_STATE,
  catchupError?: Error,
) {
  let deliverLive!: (entry: SequencedEventInternal) => void;
  const hub = {
    async catchupAndSubscribe(_threadId: ThreadId, _lastSeq: bigint, listener: typeof deliverLive) {
      if (catchupError) throw catchupError;
      deliverLive = listener;
      return { catchup, unsubscribe() {} };
    },
    async headSeq() {
      return UNDELIVERED_HEAD;
    },
  };
  const app = {
    eventSink: createNoopEventSink(),
    threadEventHub: hub,
    threadRuntime: {
      async requireOwnedThread() {},
      async liveState() {
        return liveState;
      },
    },
  } as unknown as AppServices;

  const frames: WsServerMessage[] = [];
  const peer: WsPeer = {
    request: new Request("https://app.localhost/api/threads/ws"),
    context: { app, userId: USER_ID, traceId: "gap-test" },
    send: (data) => frames.push(JSON.parse(data) as WsServerMessage),
    close: () => {},
  };

  return {
    session: createThreadWebSocketSession(peer),
    frames,
    deliverLive: (seq: bigint) => deliverLive({ seq, event: { type: EventType.RAW, event: {} } }),
    deliverEntry: (entry: SequencedEventInternal) => deliverLive(entry),
  };
}

describe("thread WS handler subscribe handoff", () => {
  it("answers a replay gap when retained transport rows cannot rebuild the cursor", async () => {
    const { session, frames } = createDelayedDeliveryHarness(
      [],
      LIVE_STATE,
      new ThreadEventReplayGapError(2_000n, 6_999n),
    );
    session.open();
    await session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r1", threadId: THREAD_ID, lastSeq: "2000" }),
    );

    expect(frames.at(-1)).toMatchObject({
      type: "gap",
      requestId: "r1",
      threadId: THREAD_ID,
      cause: "replay_limit_exceeded",
      fromSeq: "2000",
      toSeq: "6999",
    });
  });

  it("does not turn an undelivered advertised head into a client cursor", async () => {
    const { session, frames, deliverLive } = createDelayedDeliveryHarness();
    session.open();
    await session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r1", threadId: THREAD_ID, lastSeq: "0" }),
    );

    const subscribed = frames.find((frame) => frame.type === "subscribed");
    expect(subscribed).toMatchObject({ requestId: "r1", after: "0", catchup: [] });
    expect(subscribed).not.toHaveProperty("nextSeq");

    deliverLive(UNDELIVERED_HEAD);
    expect(frames.at(-1)).toMatchObject({ type: "event", seq: UNDELIVERED_HEAD.toString() });
  });
});

it("preserves typed errors in catchup and live envelopes", async () => {
  const error = {
    code: "credits_exhausted",
    message: "No credits",
    retryable: false,
    source: "system" as const,
    details: { needed: 10 },
  };
  const entry: SequencedEventInternal = {
    seq: 1000n,
    event: { type: EventType.RUN_ERROR, message: error.message },
    error,
  };
  const { session, frames, deliverEntry } = createDelayedDeliveryHarness([entry]);
  await session.onMessage(
    JSON.stringify({ type: "subscribe", requestId: "r1", threadId: THREAD_ID, lastSeq: "0" }),
  );
  expect(frames.at(-1)).toMatchObject({ catchup: [{ seq: "1000", error }] });
  deliverEntry({ ...entry, seq: 2000n });
  expect(frames.at(-1)).toMatchObject({ type: "event", seq: "2000", error });
});

it.each(["thread_not_found", "thread_deleted"])(
  "keeps a %s subscribe refusal as an unattested not_found frame",
  async (code) => {
    const frames: WsServerMessage[] = [];
    const app = {
      eventSink: createNoopEventSink(),
      threadRuntime: {
        requireOwnedThread: async () =>
          throwHttpInterrupt(
            {
              code,
              message: code === "thread_deleted" ? "Thread deleted" : "Thread not found",
              retryable: false,
              source: "system",
              details: { authenticatedUserId: USER_ID },
            },
            404,
          ),
      },
    } as unknown as AppServices;
    const session = createThreadWebSocketSession({
      request: new Request("https://app.localhost/api/threads/ws"),
      context: { app, userId: USER_ID, traceId: "concealment-test" },
      send: (data) => frames.push(JSON.parse(data) as WsServerMessage),
      close() {},
    });
    session.open();
    await session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r1", threadId: THREAD_ID, lastSeq: "0" }),
    );
    const expected = (requestId: string) => ({
      type: "error",
      requestId,
      threadId: THREAD_ID,
      kind: "error",
      error: {
        code: "not_found",
        message: "Thread not found",
        retryable: false,
        source: "system",
      },
    });
    expect(frames.filter((frame) => frame.type === "error")).toEqual([expected("r1")]);
    session.onClose();
  },
);

function createRequestHarness(options: {
  liveState: (threadId: ThreadId) => Promise<ThreadLiveState>;
  projectRepo?: unknown;
  projectWakeHub?: unknown;
}) {
  const unsubscribed: ThreadId[] = [];
  const app = {
    eventSink: createNoopEventSink(),
    threadEventHub: {
      async headSeq() {
        return 0n;
      },
      async catchupAndSubscribe(threadId: ThreadId) {
        return { catchup: [], unsubscribe: () => unsubscribed.push(threadId) };
      },
    },
    projectRepo: options.projectRepo,
    projectWakeHub: options.projectWakeHub,
    threadRuntime: {
      async requireOwnedThread() {},
      liveState: options.liveState,
    },
  } as unknown as AppServices;
  const frames: WsServerMessage[] = [];
  const session = createThreadWebSocketSession({
    request: new Request("https://app.localhost/api/threads/ws"),
    context: { app, userId: USER_ID, traceId: "request-test" },
    send: (data) => frames.push(JSON.parse(data) as WsServerMessage),
    close() {},
  });
  session.open();
  return { session, frames, unsubscribed };
}

describe("thread WS handler request ids", () => {
  it("answers a failed read with a retryable error naming the request, and disposes the lease", async () => {
    const { session, frames, unsubscribed } = createRequestHarness({
      liveState: async () => {
        throw new Error("db down");
      },
    });
    await session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r9", threadId: THREAD_ID }),
    );
    expect(frames.at(-1)).toMatchObject({
      type: "error",
      requestId: "r9",
      threadId: THREAD_ID,
      error: { retryable: true },
    });
    expect(unsubscribed).toEqual([THREAD_ID]);
  });

  it("echoes the request id from the outer catch", async () => {
    const { session, frames } = createRequestHarness({
      liveState: async () => LIVE_STATE,
      projectRepo: {
        findForMember: async () => {
          throw new Error("db down");
        },
      },
    });
    await session.onMessage(
      JSON.stringify({
        type: "catalog.subscribe",
        requestId: "r4",
        projectId: "00000000-0000-4000-8000-000000000777",
      }),
    );
    expect(frames.at(-1)).toMatchObject({
      type: "error",
      requestId: "r4",
      error: { code: "internal" },
    });
  });

  it("serves two threads' subscribes concurrently", async () => {
    const other = "00000000-0000-4000-8000-000000000902" as ThreadId;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { session, frames } = createRequestHarness({
      liveState: async (threadId) => {
        if (threadId === THREAD_ID) await gate;
        return { ...LIVE_STATE, threadId };
      },
    });
    const slow = session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r1", threadId: THREAD_ID }),
    );
    await session.onMessage(
      JSON.stringify({ type: "subscribe", requestId: "r2", threadId: other }),
    );
    expect(frames.filter((frame) => frame.type === "subscribed")).toMatchObject([
      { requestId: "r2", threadId: other },
    ]);
    release();
    await slow;
    expect(frames.filter((frame) => frame.type === "subscribed")).toHaveLength(2);
    session.onClose();
  });
});

it.each(["close", "unsubscribe"])(
  "cancels catalog acquisition when %s wins the ownership read",
  async (outcome) => {
    let resolve!: (project: unknown) => void;
    const ownership = new Promise((done) => {
      resolve = done;
    });
    let listeners = 0;
    const { session } = createRequestHarness({
      liveState: async () => LIVE_STATE,
      projectRepo: { findForMember: () => ownership },
      projectWakeHub: {
        subscribe: () => {
          listeners++;
          return () => {
            listeners--;
          };
        },
      },
    });
    const projectId = "00000000-0000-4000-8000-000000000777";
    const pending = session.onMessage(
      JSON.stringify({ type: "catalog.subscribe", requestId: "r1", projectId }),
    );
    if (outcome === "close") session.onClose();
    else
      await session.onMessage(
        JSON.stringify({ type: "catalog.unsubscribe", requestId: "r2", projectId }),
      );
    resolve({ userId: USER_ID, deletedAt: null });
    try {
      await pending;
      expect(listeners).toBe(0);
    } finally {
      session.onClose();
    }
  },
);

it("keeps readable subscriptions across role changes and only revokes lost access", async () => {
  const projectId = "00000000-0000-4000-8000-000000000777";
  const otherThread = "00000000-0000-4000-8000-000000000902" as ThreadId;
  const changes = createLocalFileAccessChanges();
  let role: "edit" | "comment" | null = "edit";
  let shared = true;
  const streams = new Map<ThreadId, (event: SequencedEventInternal) => void>();
  let catalog: (() => void) | undefined;
  const app = {
    fileAccessChanges: changes,
    eventSink: createNoopEventSink(),
    projectRepo: {
      findForMember: async () => (role ? { role } : null),
    },
    projectWakeHub: {
      subscribe({ listener }: { listener: (hint: WsServerMessage) => void }) {
        catalog = () => listener({ type: "chat-uploads-hint", projectId });
        return () => {
          catalog = undefined;
        };
      },
    },
    threadRuntime: {
      async requireOwnedThread(threadId: ThreadId) {
        if (!role || (threadId === otherThread && !shared))
          throwHttpInterrupt(
            {
              code: "thread_not_found",
              message: "Thread not found",
              retryable: false,
              source: "system",
            },
            404,
          );
        return { projectId };
      },
      async liveState(threadId: ThreadId) {
        return { ...LIVE_STATE, threadId };
      },
    },
    threadEventHub: {
      async catchupAndSubscribe(
        threadId: ThreadId,
        _seq: bigint,
        listener: (event: SequencedEventInternal) => void,
      ) {
        streams.set(threadId, listener);
        return { catchup: [], unsubscribe: () => streams.delete(threadId) };
      },
    },
  } as unknown as AppServices;
  const frames: WsServerMessage[] = [];
  const session = createThreadWebSocketSession({
    request: new Request("https://app.localhost/api/threads/ws"),
    context: { app, userId: USER_ID, traceId: "access-test" },
    send: (data) => frames.push(JSON.parse(data) as WsServerMessage),
    close() {},
  });
  const changeAccess = async (change: Parameters<typeof changes.publish>[0]) => {
    await changes.publish(change);
    await new Promise<void>((done) => setImmediate(done));
  };
  const deliver = (seq: bigint) => {
    catalog?.();
    for (const stream of streams.values())
      stream({ seq, event: { type: EventType.RAW, event: {} } });
  };
  session.open();
  try {
    await session.onMessage(
      JSON.stringify({ type: "catalog.subscribe", requestId: "r1", projectId }),
    );
    for (const [i, threadId] of [THREAD_ID, otherThread].entries())
      await session.onMessage(
        JSON.stringify({ type: "subscribe", requestId: `r${i + 2}`, threadId, lastSeq: "0" }),
      );
    frames.length = 0;

    role = "comment";
    await changeAccess({ projectId, userId: USER_ID });
    deliver(1n);
    expect(frames).toMatchObject([
      { type: "chat-uploads-hint", projectId },
      { type: "event", threadId: THREAD_ID },
      { type: "event", threadId: otherThread },
    ]);
    frames.length = 0;

    shared = false;
    await changeAccess({ rootThreadId: otherThread });
    deliver(2n);
    expect(frames).toMatchObject([
      { type: "error", threadId: otherThread, error: { code: "not_found" } },
      { type: "chat-uploads-hint", projectId },
      { type: "event", threadId: THREAD_ID },
    ]);
    frames.length = 0;

    role = null;
    await changeAccess({ projectId, userId: USER_ID });
    deliver(3n);
    expect(frames).toMatchObject([
      { type: "project-chats-hint", projectId, recheckTabs: true },
      { type: "error", threadId: THREAD_ID, error: { code: "not_found" } },
    ]);
  } finally {
    session.onClose();
  }
});
