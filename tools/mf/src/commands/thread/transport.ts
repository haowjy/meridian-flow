import {
  API_THREADS_WS_PATH,
  apiThreadCancelPath,
  cancelTurnResponseSchema,
  type SequencedEvent,
  type ThreadLiveState,
} from "@meridian/contracts/protocol";
import {
  type ThreadGapEvent,
  ThreadSocketClient,
  type ThreadTransport,
} from "@meridian/thread-client";
import WebSocket from "ws";
import { CliError } from "../../core/cli-error";
import { type Clock, systemClock } from "../../core/clock";
import type { Session } from "../../core/session";
import { jsonResponse } from "../../core/session";

export function createThreadClient(
  session: Session,
  clock: Clock = systemClock,
): ThreadSocketClient {
  const url = new URL(API_THREADS_WS_PATH, session.serverUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return new ThreadSocketClient({
    url: () => url.toString(),
    webSocketFactory: (address) => new WebSocket(address, { headers: { cookie: session.cookie } }),
    timers: clock,
    toError: (error) =>
      error.retryable
        ? new Error(`Thread socket error: ${error.message}`)
        : new CliError("protocol", `Thread socket error: ${error.message}`, { details: error }),
    cancelTurn: (threadId, turnId) =>
      session.request("POST", apiThreadCancelPath(threadId, turnId), undefined, {
        decode: jsonResponse(cancelTurnResponseSchema),
      }),
  });
}

const CONNECT_TIMEOUT_MS = 10_000;

export async function connectThreadClient(session: Session): Promise<ThreadSocketClient> {
  const transport = createThreadClient(session);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new CliError("timeout", "Timed out connecting the thread socket")),
      CONNECT_TIMEOUT_MS,
    );
    const stop = transport.onConnectionState((state) => {
      if (state.kind !== "connected") return;
      clearTimeout(timer);
      queueMicrotask(() => stop());
      resolve();
    });
    transport.connect();
  }).catch((error) => {
    transport.disconnect();
    throw error;
  });
  return transport;
}

type SubscriptionItem =
  | { type: "event"; event: SequencedEvent }
  | { type: "live"; state: ThreadLiveState }
  | { type: "gap"; gap: ThreadGapEvent }
  | { type: "error"; error: Error };

export function subscribeThread(
  transport: ThreadTransport,
  threadId: string,
  after: string,
  clock: Clock = systemClock,
) {
  const queue: SubscriptionItem[] = [];
  let wake: (() => void) | undefined;
  const push = (item: SubscriptionItem) => {
    queue.push(item);
    wake?.();
  };
  const unsubscribe = transport.subscribe(
    threadId,
    {
      onEvent: (event) => push({ type: "event", event }),
      onLiveState: (state) => push({ type: "live", state }),
      onGap: (gap) => push({ type: "gap", gap }),
      onError: (error) => {
        if (error instanceof CliError) push({ type: "error", error });
      },
      onConnectionState: (state) => {
        if (state.kind === "unauthorized" || state.kind === "terminal")
          push({
            type: "error",
            error: new CliError(
              "unavailable",
              `Thread socket closed (${state.code ?? "?"} ${state.reason})`,
            ),
          });
      },
    },
    { after },
  );
  return {
    unsubscribe,
    reject: (error: Error) => push({ type: "error", error }),
    async next(deadlineAt: number): Promise<SubscriptionItem> {
      if (clock.now() >= deadlineAt)
        throw new CliError("timeout", "Timed out waiting for thread events");
      if (!queue.length)
        await new Promise<void>((resolve, reject) => {
          const timer = clock.setTimeout(() => {
            wake = undefined;
            reject(new CliError("timeout", "Timed out waiting for thread events"));
          }, deadlineAt - clock.now());
          wake = () => {
            clock.clearTimeout(timer);
            wake = undefined;
            resolve();
          };
        });
      const item = queue.shift();
      if (!item) throw new Error("Subscription woke without an item");
      if (item.type === "error") throw item.error;
      return item;
    },
  };
}
