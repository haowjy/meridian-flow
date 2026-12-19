import { nativeLocks } from "../cross-context-locks";
import { type Backend, computeCpuThreads } from "./device";
import meldWorkerUrl from "./meld.worker.ts?worker&url";
import { MELD_CACHE_NAME, MELD_LOCK_NAME, MELD_MODEL_SPEC } from "./model-spec";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol";

const DIP_FRAME_TIMEOUT_MS = 2_000;

/** The worker was stopped on purpose: Off, hidden, Remove, or the view went away. Never a failure. */
export class WorkerCancelledError extends Error {
  constructor() {
    super("MELD worker cancelled");
  }
}

/** Cache API lost the model files (Remove in another tab, or browser eviction). */
export class ModelFilesMissingError extends Error {}

export type WorkerFailureKind = "device_lost" | "error";

export type StartOutcome =
  | {
      kind: "ready";
      session: WorkerSession;
      ortEntry: "jspi" | "webgpu" | "wasm";
      initMs: number;
      crossOriginIsolated: boolean;
    }
  | { kind: "cancelled" }
  | { kind: "files_missing" }
  | { kind: "failed"; reason: string };

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type Transport = { post: (msg: WorkerRequest) => void };

type PendingCall = {
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/**
 * A worker that may be running: its transport, its RPC calls and the
 * `flow:meld-worker` lock. `dispose()` tears all of it down exactly once.
 */
export class WorkerSession {
  private pending = new Map<number, PendingCall>();
  private nextId = 1;
  private teardown: Array<() => void> = [];
  private disposed = false;
  private transport: Transport | null = null;
  /** Set once the session is ready; failures before then settle the start attempt instead. */
  onFailure: ((reason: string, kind: WorkerFailureKind) => void) | null = null;

  constructor(readonly backend: Backend) {}

  own(teardown: () => void): void {
    if (this.disposed) {
      teardown();
      return;
    }
    this.teardown.push(teardown);
  }

  attach(transport: Transport): void {
    this.transport = transport;
  }

  receive(msg: WorkerResponse): void {
    if (msg.type === "device-lost") {
      this.fail(msg.reason, "device_lost");
      return;
    }
    const call = this.pending.get(msg.id);
    if (!call) return;
    this.pending.delete(msg.id);
    clearTimeout(call.timer);
    if (msg.type === "error") {
      call.reject(
        msg.filesMissing ? new ModelFilesMissingError(msg.message) : new Error(msg.message),
      );
    } else {
      call.resolve(msg);
    }
  }

  /** A backend failure (worker error, device lost). Rejects pending calls with it. */
  fail(reason: string, kind: WorkerFailureKind = "error"): void {
    if (this.disposed) return;
    this.rejectAll(() => new Error(reason));
    this.onFailure?.(reason, kind);
  }

  rpc(request: DistributiveOmit<WorkerRequest, "id">, timeoutMs: number): Promise<WorkerResponse> {
    if (this.disposed || !this.transport) return Promise.reject(new WorkerCancelledError());
    const transport = this.transport;
    const id = this.nextId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MELD worker timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      transport.post({ ...request, id } as WorkerRequest);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.onFailure = null;
    this.rejectAll(() => new WorkerCancelledError());
    for (const fn of this.teardown.reverse()) {
      try {
        fn();
      } catch {
        // Teardown continues past a failing step so the lock is always released.
      }
    }
    this.teardown = [];
  }

  private rejectAll(error: () => Error): void {
    for (const call of this.pending.values()) {
      clearTimeout(call.timer);
      call.reject(error());
    }
    this.pending.clear();
  }
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new WorkerCancelledError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new WorkerCancelledError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** Resolves with the lock's release once this tab holds `flow:meld-worker`. */
function acquireWorkerLock(signal: AbortSignal): Promise<() => void> {
  const locks = nativeLocks();
  if (!locks) return Promise.resolve(() => {});
  return new Promise<() => void>((resolve, reject) => {
    let release!: () => void;
    const held = new Promise<void>((done) => {
      release = done;
    });
    locks
      .request(MELD_LOCK_NAME, { mode: "exclusive", signal }, () => {
        resolve(release);
        return held;
      })
      .catch((err: unknown) => {
        reject(signal.aborted ? new WorkerCancelledError() : err);
      });
  });
}

function openGpuTransport(session: WorkerSession): void {
  const worker = new Worker(new URL("./meld.worker.ts", import.meta.url), { type: "module" });
  session.own(() => worker.terminate());
  worker.onmessage = (event: MessageEvent<WorkerResponse>) => session.receive(event.data);
  worker.onerror = (event: ErrorEvent) => session.fail(event.message || "Worker error");
  session.attach({ post: (msg) => worker.postMessage(msg) });
}

/** Tier 2: the worker runs inside the hidden DIP iframe and talks over a MessagePort. */
async function openCpuTransport(session: WorkerSession, signal: AbortSignal): Promise<void> {
  const iframe = document.createElement("iframe");
  iframe.src = "/meld-worker-frame";
  iframe.style.display = "none";
  iframe.setAttribute("aria-hidden", "true");

  let frameReady!: (isolated: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    frameReady = resolve;
  });
  const onFrameMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin || event.source !== iframe.contentWindow) return;
    const data = event.data as { type?: string; crossOriginIsolated?: boolean; message?: string };
    if (data?.type === "meld-dip-ready") frameReady(Boolean(data.crossOriginIsolated));
    else if (data?.type === "meld-dip-worker-error")
      session.fail(data.message || "DIP worker error");
  };
  window.addEventListener("message", onFrameMessage);
  session.own(() => {
    window.removeEventListener("message", onFrameMessage);
    iframe.remove();
  });
  document.body.appendChild(iframe);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("DIP frame timed out")), DIP_FRAME_TIMEOUT_MS);
  });
  try {
    const isolated = await abortable(Promise.race([ready, timedOut]), signal);
    if (!isolated) throw new Error("DIP frame is not crossOriginIsolated");
  } finally {
    clearTimeout(timer);
  }

  const channel = new MessageChannel();
  channel.port1.onmessage = (event: MessageEvent<WorkerResponse>) => session.receive(event.data);
  channel.port1.start();
  session.own(() => {
    try {
      iframe.contentWindow?.postMessage({ type: "terminate" }, window.location.origin);
    } catch {
      // The frame is removed next anyway.
    }
    channel.port1.close();
  });
  iframe.contentWindow?.postMessage(
    { type: "spawn", workerUrl: new URL(meldWorkerUrl, window.location.origin).href },
    window.location.origin,
    [channel.port2],
  );
  session.attach({ post: (msg) => channel.port1.postMessage(msg) });
}

/**
 * One attempt to bring a worker to ready. It owns the lock, the transport and
 * its outcome: every exit other than `ready` releases both, and the attempt
 * settles exactly once. Only `failed` is a backend failure.
 */
export async function startWorker(
  backend: Backend,
  signal: AbortSignal,
  warmupTimeoutMs: number,
): Promise<StartOutcome> {
  const session = new WorkerSession(backend);
  try {
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      throw new WorkerCancelledError();
    }
    session.own(await acquireWorkerLock(signal));
    if (signal.aborted) throw new WorkerCancelledError();

    let crossOriginIsolated =
      typeof window !== "undefined" ? Boolean(window.crossOriginIsolated) : false;
    if (backend === "gpu") openGpuTransport(session);
    else {
      await openCpuTransport(session, signal);
      crossOriginIsolated = true;
    }

    const initRes = await abortable(
      session.rpc(
        {
          type: "init",
          tier: backend,
          threads: backend === "gpu" ? 1 : computeCpuThreads(),
          cacheName: MELD_CACHE_NAME,
          ortWasmBasePath: MELD_MODEL_SPEC.ortWasmBasePath,
        },
        warmupTimeoutMs,
      ),
      signal,
    );
    if (signal.aborted) throw new WorkerCancelledError();
    const ortEntry: "jspi" | "webgpu" | "wasm" =
      backend === "gpu" ? (initRes.type === "init-ok" && initRes.jspi ? "jspi" : "webgpu") : "wasm";
    const initMs =
      initRes.type === "init-ok" ? Math.max(0, Math.round(initRes.loadMs + initRes.warmupMs)) : 0;
    return { kind: "ready", session, ortEntry, initMs, crossOriginIsolated };
  } catch (err) {
    session.dispose();
    if (signal.aborted || err instanceof WorkerCancelledError) return { kind: "cancelled" };
    if (err instanceof ModelFilesMissingError) return { kind: "files_missing" };
    return { kind: "failed", reason: err instanceof Error ? err.message : String(err) };
  }
}
