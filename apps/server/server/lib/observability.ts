import {
  CorrelatingEventSink,
  DeferredEventSink,
  type EventQuery,
  type EventSink,
  emitEvent,
} from "../domains/observability/index.js";
import { bindWriteKeyLog, writeKeysEnabled } from "../shared/write-keys.js";
import { PROCESS_SHUTDOWN_DEADLINE_MS } from "./shutdown-deadlines.js";

const OBSERVABILITY_KEY = Symbol.for("meridian.api.observability.v1");
type ObservabilityGlobal = typeof globalThis & {
  [OBSERVABILITY_KEY]?: {
    sink: DeferredEventSink;
    correlatedSink: CorrelatingEventSink;
    eventQuery?: EventQuery;
    delegateBound: boolean;
    shutdownInstalled: boolean;
    shutdownPromise?: Promise<void>;
    shutdownCallbacks: Array<() => Promise<void> | void>;
  };
};

function state() {
  const store = globalThis as ObservabilityGlobal;
  if (!store[OBSERVABILITY_KEY]) {
    const sink = new DeferredEventSink();
    store[OBSERVABILITY_KEY] = {
      sink,
      correlatedSink: new CorrelatingEventSink(sink),
      delegateBound: false,
      shutdownInstalled: false,
      shutdownCallbacks: [],
    };
  }
  return store[OBSERVABILITY_KEY];
}

export function getProcessEventSink(): EventSink {
  return state().correlatedSink;
}

export function getOrBindProcessObservability(
  createDelegate: () => {
    sink: EventSink;
    eventQuery?: EventQuery;
  },
): { sink: EventSink; eventQuery?: EventQuery } {
  const current = state();
  if (!current.delegateBound) {
    const delegate = createDelegate();
    current.sink.bind(delegate.sink);
    if (writeKeysEnabled)
      bindWriteKeyLog((payload) =>
        emitEvent(current.correlatedSink, {
          level: "info",
          source: "drizzle.transaction",
          name: "write_keys.attempt",
          payload,
        }),
      );
    current.eventQuery = delegate.eventQuery;
    current.delegateBound = true;
  }
  return {
    sink: current.correlatedSink,
    ...(current.eventQuery !== undefined && { eventQuery: current.eventQuery }),
  };
}

export function registerProcessShutdownCallback(callback: () => Promise<void> | void): void {
  state().shutdownCallbacks.push(callback);
}

function shutdownProcessResources(deadlineMs: number): Promise<void> {
  const current = state();
  if (!current.shutdownPromise) {
    let deadline: ReturnType<typeof setTimeout>;
    const work = (async () => {
      await Promise.allSettled(
        current.shutdownCallbacks.map((callback) => Promise.resolve().then(callback)),
      );
      await current.sink.flush().catch(() => undefined);
    })();
    const expired = new Promise<void>((resolve) => {
      deadline = setTimeout(resolve, deadlineMs);
      deadline.unref();
    });
    current.shutdownPromise = Promise.race([work, expired]).finally(() => clearTimeout(deadline));
  }
  return current.shutdownPromise;
}

export function installObservabilityShutdownHooks(options: { deadlineMs?: number } = {}): void {
  const current = state();
  if (current.shutdownInstalled) return;
  current.shutdownInstalled = true;
  let signalReceived = false;
  const shutdown = () => {
    if (signalReceived) {
      process.exit(1);
      return;
    }
    signalReceived = true;
    void shutdownProcessResources(options.deadlineMs ?? PROCESS_SHUTDOWN_DEADLINE_MS).finally(() =>
      process.exit(0),
    );
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
