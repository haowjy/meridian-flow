import { deferred, nativeLocks } from "../cross-context-locks";
import meldWorkerUrl from "./meld.worker.ts?worker&url";
import type { CanonicalHotspot } from "./meld-math";
import {
  downloadAndInstallModel,
  isModelInstalled,
  readMeldEnabled,
  removeInstalledModel,
  writeMeldEnabled,
} from "./meld-store";
import { MELD_CACHE_NAME, MELD_LOCK_NAME, MELD_MODEL_SPEC } from "./model-spec";
import type { DetectorEligibility, DetectorState } from "./types";
import type { WorkerRequest, WorkerResponse } from "./worker-protocol";

const FAILURES_STORAGE_KEY = "flow:meld-backend-failures";
const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TIER_FAILURES = 2;
const WARMUP_COLD_TIMEOUT_MS = 30_000;
const WARMUP_WARM_TIMEOUT_MS = 15_000;
const WATCHDOG_GPU_TIMEOUT_MS = 25_000;
const WATCHDOG_CPU_TIMEOUT_MS = 45_000;
const IDLE_UNLOAD_MS = 3 * 60 * 1000;
const HIDDEN_GRACE_MS = 5_000;
const DIP_PROBE_TIMEOUT_MS = 2_000;

type TierKey = "tier1" | "tier2";

type FailureRecord = {
  browserUa: string;
  tiers: Partial<Record<TierKey, { count: number; lastAt: number }>>;
};

export type DeviceCapabilities =
  | { kind: "unsupported"; reason: "mobile" | "low_memory" | "no_fast_compute" }
  | { kind: "capable"; hasGpu: boolean; hasDip: boolean };

export type ScoreJobResult = {
  score: number;
  truncated: boolean;
  canonicalHotspots: CanonicalHotspot[];
  backend: "gpu" | "cpu";
  maxTokens: number;
  ms: number;
};

function currentUa(): string {
  return typeof navigator !== "undefined" ? navigator.userAgent : "";
}

export function readFailureRecord(): FailureRecord {
  const ua = currentUa();
  if (typeof localStorage === "undefined") return { browserUa: ua, tiers: {} };
  try {
    const raw = localStorage.getItem(FAILURES_STORAGE_KEY);
    if (!raw) return { browserUa: ua, tiers: {} };
    const parsed = JSON.parse(raw) as FailureRecord;
    if (!parsed || parsed.browserUa !== ua || typeof parsed.tiers !== "object") {
      return { browserUa: ua, tiers: {} };
    }
    return parsed;
  } catch {
    return { browserUa: ua, tiers: {} };
  }
}

export function isTierBlocked(tier: TierKey, now = Date.now()): boolean {
  const rec = readFailureRecord();
  const entry = rec.tiers[tier];
  if (!entry) return false;
  if (now - entry.lastAt > FAILURE_WINDOW_MS) return false;
  return entry.count >= MAX_TIER_FAILURES;
}

export function recordTierFailure(tier: TierKey, now = Date.now()): number {
  const rec = readFailureRecord();
  const prev = rec.tiers[tier];
  const count = prev && now - prev.lastAt <= FAILURE_WINDOW_MS ? prev.count + 1 : 1;
  rec.tiers[tier] = { count, lastAt: now };
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(FAILURES_STORAGE_KEY, JSON.stringify(rec));
    } catch {
      // Ignore storage errors.
    }
  }
  return count;
}

export function clearFailureRecord(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(FAILURES_STORAGE_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function computeCpuThreads(): number {
  const cores = (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 4;
  return cores >= 12 ? 6 : Math.min(4, Math.max(2, Math.floor(cores / 2)));
}

function isMobileBrowser(): boolean {
  if (typeof navigator === "undefined" || typeof window === "undefined") return false;
  if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return true;
  if (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches &&
    !window.matchMedia("(pointer: fine)").matches
  ) {
    return true;
  }
  return false;
}

function isWebKitNonChromium(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Brave/i.test(ua);
}

let cachedDipProbe: Promise<boolean> | null = null;

function probeDipFrame(): Promise<boolean> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return Promise.resolve(false);
  }
  if (cachedDipProbe) return cachedDipProbe;

  cachedDipProbe = new Promise<boolean>((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.src = "/meld-worker-frame";
    iframe.style.display = "none";
    iframe.setAttribute("aria-hidden", "true");

    let settled = false;
    const finish = (isolated: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      iframe.remove();
      resolve(isolated);
    };

    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== iframe.contentWindow) {
        return;
      }
      const data = event.data as { type?: string; crossOriginIsolated?: boolean } | null;
      if (data?.type === "meld-dip-ready" || data?.type === "meld-dip-probe") {
        finish(Boolean(data.crossOriginIsolated));
      }
    };

    const timer = setTimeout(() => finish(false), DIP_PROBE_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);
  });

  return cachedDipProbe;
}

export async function probeDeviceCapabilities(): Promise<DeviceCapabilities> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { kind: "unsupported", reason: "no_fast_compute" };
  }
  if (isMobileBrowser()) {
    return { kind: "unsupported", reason: "mobile" };
  }
  const mem = (navigator as { deviceMemory?: number }).deviceMemory;
  if (typeof mem === "number" && mem < 4) {
    return { kind: "unsupported", reason: "low_memory" };
  }

  let hasGpu = false;
  try {
    const gpu = (
      navigator as {
        gpu?: {
          requestAdapter: () => Promise<{ features?: { has: (f: string) => boolean } } | null>;
        };
      }
    ).gpu;
    if (gpu && typeof gpu.requestAdapter === "function") {
      const adapter = await gpu.requestAdapter();
      hasGpu = Boolean(adapter?.features?.has("shader-f16"));
    }
  } catch {
    hasGpu = false;
  }

  let hasDip = false;
  if (!isWebKitNonChromium() && (navigator.hardwareConcurrency || 0) >= 4) {
    hasDip = await probeDipFrame();
  }

  if (!hasGpu && !hasDip) {
    return { kind: "unsupported", reason: "no_fast_compute" };
  }
  return { kind: "capable", hasGpu, hasDip };
}

export async function checkDeviceEligibility(): Promise<DetectorEligibility> {
  const caps = await probeDeviceCapabilities();
  if (caps.kind === "unsupported") return caps;
  if (caps.hasGpu && !isTierBlocked("tier1")) {
    return { kind: "eligible", backend: "gpu" };
  }
  if (caps.hasDip && !isTierBlocked("tier2")) {
    return { kind: "eligible", backend: "cpu" };
  }
  return { kind: "unsupported", reason: "no_fast_compute" };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

type ActiveWorkerHandle = {
  backend: "gpu" | "cpu";
  postMessage: (msg: WorkerRequest) => void;
  terminate: () => void;
};

type PendingCall = {
  resolve: (res: WorkerResponse) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

class MeldRuntimeController {
  private state: DetectorState | null = null;
  private capabilities: DeviceCapabilities | null = null;
  private listeners = new Set<() => void>();
  private initPromise: Promise<void> | null = null;

  private downloadAbort: AbortController | null = null;

  private worker: ActiveWorkerHandle | null = null;
  private workerReadyPromise: Promise<void> | null = null;
  private lockRelease: (() => void) | null = null;
  private lockAbort: AbortController | null = null;
  private nextReqId = 1;
  private pending = new Map<number, PendingCall>();
  private inFlightScore = false;
  private warmedUpTiers = new Set<"gpu" | "cpu">();

  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;
  private visibilityBound = false;

  // Test/QA hooks (not exported from index.ts)
  public testHooks: {
    checkQuota?: () => Promise<boolean>;
    modelBaseUrl?: string;
    forceWarmupTimeoutMs?: number;
    forceWatchdogTimeoutMs?: number;
    idleUnloadMs?: number;
    hiddenGraceMs?: number;
  } = {};

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.initPromise && typeof window !== "undefined") {
      this.initPromise = this.bootstrap();
    }
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DetectorState | null => {
    return this.state;
  };

  private emit(next: DetectorState): void {
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private bindVisibility(): void {
    if (this.visibilityBound || typeof document === "undefined") return;
    this.visibilityBound = true;
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.onTabHidden();
      } else {
        if (this.hiddenTimer) {
          clearTimeout(this.hiddenTimer);
          this.hiddenTimer = null;
        }
      }
    });
  }

  private selectBackend(
    caps: Extract<DeviceCapabilities, { kind: "capable" }>,
  ): "gpu" | "cpu" | null {
    if (caps.hasGpu && !isTierBlocked("tier1")) return "gpu";
    if (caps.hasDip && !isTierBlocked("tier2")) return "cpu";
    return null;
  }

  private preferredBackend(caps: Extract<DeviceCapabilities, { kind: "capable" }>): "gpu" | "cpu" {
    return caps.hasGpu ? "gpu" : "cpu";
  }

  async bootstrap(): Promise<void> {
    this.bindVisibility();
    const [caps, installed] = await Promise.all([probeDeviceCapabilities(), isModelInstalled()]);
    this.capabilities = caps;

    if (caps.kind === "unsupported") {
      this.emit({ kind: "unsupported", reason: caps.reason, cached: installed });
      return;
    }

    const activeBackend = this.selectBackend(caps);
    if (!installed) {
      if (!activeBackend) {
        this.emit({ kind: "unsupported", reason: "no_fast_compute", cached: false });
        return;
      }
      this.emit({ kind: "not_downloaded", backend: activeBackend });
      return;
    }

    const enabled = readMeldEnabled();
    this.emit({
      kind: "installed",
      backend: activeBackend ?? this.preferredBackend(caps),
      enabled,
      runtime: activeBackend ? "idle" : "unavailable",
    });
  }

  download = (): void => {
    const cur = this.state;
    if (cur?.kind !== "not_downloaded") return;

    const backend = cur.backend;
    this.downloadAbort?.abort();
    const abort = new AbortController();
    this.downloadAbort = abort;

    this.emit({
      kind: "downloading",
      backend,
      receivedBytes: 0,
      totalBytes: MELD_MODEL_SPEC.totalBytes,
    });

    void downloadAndInstallModel({
      signal: abort.signal,
      baseUrl: this.testHooks.modelBaseUrl,
      checkQuota: this.testHooks.checkQuota,
      onProgress: (receivedBytes, totalBytes) => {
        if (this.downloadAbort !== abort || abort.signal.aborted) return;
        this.emit({ kind: "downloading", backend, receivedBytes, totalBytes });
      },
    }).then((outcome) => {
      if (this.downloadAbort !== abort) return;
      this.downloadAbort = null;
      if (outcome.ok) {
        const enabled = readMeldEnabled();
        this.emit({ kind: "installed", backend, enabled, runtime: "idle" });
      } else if (outcome.cancelled) {
        this.emit({ kind: "not_downloaded", backend });
      } else {
        this.emit({ kind: "not_downloaded", backend, lastError: outcome.error });
      }
    });
  };

  cancelDownload = (): void => {
    if (this.downloadAbort) {
      this.downloadAbort.abort();
      this.downloadAbort = null;
    }
    const cur = this.state;
    if (cur?.kind === "downloading") {
      this.emit({ kind: "not_downloaded", backend: cur.backend });
    }
  };

  setEnabled = (on: boolean): void => {
    writeMeldEnabled(on);
    const cur = this.state;
    if (cur?.kind !== "installed") return;
    if (!on) {
      this.unloadWorker();
      this.emit({
        ...cur,
        enabled: false,
        runtime: cur.runtime === "unavailable" ? "unavailable" : "idle",
      });
    } else {
      this.emit({ ...cur, enabled: true });
    }
  };

  remove = async (): Promise<void> => {
    this.cancelDownload();
    this.unloadWorker();
    await removeInstalledModel();

    const caps = this.capabilities;
    if (!caps || caps.kind === "unsupported") {
      this.emit({
        kind: "unsupported",
        reason: caps?.reason ?? "no_fast_compute",
        cached: false,
      });
      return;
    }
    const activeBackend = this.selectBackend(caps) ?? this.preferredBackend(caps);
    this.emit({ kind: "not_downloaded", backend: activeBackend });
  };

  retry = (): void => {
    clearFailureRecord();
    const cur = this.state;
    const caps = this.capabilities;
    if (!cur || !caps || caps.kind === "unsupported") return;

    const backend = this.selectBackend(caps) ?? this.preferredBackend(caps);
    if (cur.kind === "not_downloaded") {
      this.emit({ kind: "not_downloaded", backend });
      this.download();
      return;
    }
    if (cur.kind === "installed") {
      this.unloadWorker();
      this.emit({ kind: "installed", backend, enabled: cur.enabled, runtime: "idle" });
    }
  };

  /** Called by scheduler when leaving a prose view (`viewKey === null`). */
  notifyNoActiveView(): void {
    this.unloadWorker();
  }

  private onTabHidden(): void {
    if (!this.worker && !this.lockAbort) return;
    // Cancel pending lock acquisition immediately so hidden tabs never queue.
    if (this.lockAbort && !this.worker) {
      this.lockAbort.abort();
      this.lockAbort = null;
    }
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    const grace = this.testHooks.hiddenGraceMs ?? HIDDEN_GRACE_MS;
    if (!this.inFlightScore) {
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = null;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.unloadWorker();
        }
      }, grace);
    } else {
      // Wait up to grace ms for the single in-flight paragraph, then force-terminate.
      this.hiddenTimer = setTimeout(() => {
        this.hiddenTimer = null;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.unloadWorker();
        }
      }, grace);
    }
  }

  private scheduleIdleUnload(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const delay = this.testHooks.idleUnloadMs ?? IDLE_UNLOAD_MS;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.unloadWorker();
    }, delay);
  }

  unloadWorker(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.hiddenTimer) {
      clearTimeout(this.hiddenTimer);
      this.hiddenTimer = null;
    }
    if (this.lockAbort) {
      this.lockAbort.abort();
      this.lockAbort = null;
    }
    for (const [, call] of this.pending) {
      clearTimeout(call.timer);
      call.reject(new Error("MELD worker unloaded"));
    }
    this.pending.clear();
    this.inFlightScore = false;
    this.workerReadyPromise = null;

    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.lockRelease) {
      this.lockRelease();
      this.lockRelease = null;
    }

    const cur = this.state;
    if (cur?.kind === "installed" && (cur.runtime === "ready" || cur.runtime === "loading")) {
      this.emit({ ...cur, runtime: "idle" });
    }
  }

  private async acquireVisibleWorkerLock(): Promise<void> {
    if (this.lockRelease) return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") {
      throw new Error("Tab is hidden");
    }
    const locks = nativeLocks();
    if (!locks) return;

    const abort = new AbortController();
    this.lockAbort = abort;
    const acquired = deferred<void>();
    const release = deferred<void>();

    void locks
      .request(MELD_LOCK_NAME, { mode: "exclusive", signal: abort.signal }, async () => {
        this.lockAbort = null;
        this.lockRelease = () => release.resolve();
        acquired.resolve();
        await release.promise;
      })
      .catch((err) => {
        this.lockAbort = null;
        acquired.reject(err instanceof Error ? err : new Error(String(err)));
      });

    await acquired.promise;
  }

  private async spawnWorker(backend: "gpu" | "cpu"): Promise<ActiveWorkerHandle> {
    if (backend === "gpu") {
      const worker = new Worker(new URL("./meld.worker.ts", import.meta.url), {
        type: "module",
      });
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        this.handleWorkerMessage(backend, event.data);
      };
      worker.onerror = (event: ErrorEvent) => {
        this.handleWorkerFailure(backend, event.message || "Worker error");
      };
      return {
        backend,
        postMessage: (msg) => worker.postMessage(msg),
        terminate: () => worker.terminate(),
      };
    }

    // Tier 2: spawn worker inside hidden DIP iframe (/meld-worker-frame) with MessagePort.
    const iframe = document.createElement("iframe");
    iframe.src = "/meld-worker-frame";
    iframe.style.display = "none";
    iframe.setAttribute("aria-hidden", "true");

    const ready = deferred<void>();
    const onFrameMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== iframe.contentWindow) return;
      const data = event.data as {
        type?: string;
        crossOriginIsolated?: boolean;
        message?: string;
      } | null;
      if (data?.type === "meld-dip-ready") {
        if (data.crossOriginIsolated) {
          ready.resolve();
        } else {
          ready.reject(new Error("DIP frame is not crossOriginIsolated"));
        }
      } else if (data?.type === "meld-dip-worker-error") {
        this.handleWorkerFailure("cpu", data.message || "DIP worker error");
      }
    };

    window.addEventListener("message", onFrameMessage);
    document.body.appendChild(iframe);

    const readyTimer = setTimeout(() => {
      ready.reject(new Error("DIP frame timed out"));
    }, DIP_PROBE_TIMEOUT_MS);

    try {
      await ready.promise;
    } catch (err) {
      clearTimeout(readyTimer);
      window.removeEventListener("message", onFrameMessage);
      iframe.remove();
      throw err;
    }
    clearTimeout(readyTimer);

    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<WorkerResponse>) => {
      this.handleWorkerMessage("cpu", event.data);
    };
    channel.port1.start();

    const absoluteWorkerUrl = new URL(meldWorkerUrl, window.location.origin).href;
    iframe.contentWindow?.postMessage(
      { type: "spawn", workerUrl: absoluteWorkerUrl },
      window.location.origin,
      [channel.port2],
    );

    return {
      backend: "cpu",
      postMessage: (msg) => channel.port1.postMessage(msg),
      terminate: () => {
        try {
          iframe.contentWindow?.postMessage({ type: "terminate" }, window.location.origin);
        } catch {
          // Ignore postMessage failure during teardown.
        }
        channel.port1.close();
        window.removeEventListener("message", onFrameMessage);
        iframe.remove();
      },
    };
  }

  private handleWorkerMessage(backend: "gpu" | "cpu", msg: WorkerResponse): void {
    if (msg.type === "device-lost") {
      this.handleWorkerFailure(backend, msg.reason);
      return;
    }
    const call = this.pending.get(msg.id);
    if (!call) return;
    this.pending.delete(msg.id);
    clearTimeout(call.timer);
    if (msg.type === "error") {
      call.reject(new Error(msg.message));
    } else {
      call.resolve(msg);
    }
  }

  private sendRpc(
    handle: ActiveWorkerHandle,
    request: DistributiveOmit<WorkerRequest, "id">,
    timeoutMs: number,
  ): Promise<WorkerResponse> {
    const id = this.nextReqId++;
    return new Promise<WorkerResponse>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MELD worker timeout (${timeoutMs}ms)`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      handle.postMessage({ ...request, id } as WorkerRequest);
    });
  }

  private handleWorkerFailure(backend: "gpu" | "cpu", reason: string): void {
    const tier: TierKey = backend === "gpu" ? "tier1" : "tier2";
    console.warn(`[prose-check] ${backend} worker failure:`, reason);
    recordTierFailure(tier);
    this.unloadWorker();

    const cur = this.state;
    const caps = this.capabilities;
    if (cur?.kind !== "installed" || !caps || caps.kind !== "capable") return;

    const nextBackend = this.selectBackend(caps);
    if (nextBackend) {
      this.emit({ ...cur, backend: nextBackend, runtime: "idle" });
    } else {
      this.emit({ ...cur, backend, runtime: "unavailable" });
    }
  }

  private async ensureWorkerReady(): Promise<ActiveWorkerHandle> {
    if (this.worker && this.state?.kind === "installed" && this.state.runtime === "ready") {
      return this.worker;
    }
    if (this.workerReadyPromise) {
      await this.workerReadyPromise;
      if (this.worker) return this.worker;
    }

    const cur = this.state;
    const caps = this.capabilities;
    if (cur?.kind !== "installed" || !cur.enabled || !caps || caps.kind !== "capable") {
      throw new Error("Local detector is not active");
    }

    const backend = this.selectBackend(caps);
    if (!backend) {
      this.emit({ ...cur, runtime: "unavailable" });
      throw new Error("No eligible MELD backend available");
    }

    const boot = (async () => {
      this.emit({ ...cur, backend, runtime: "loading" });
      await this.acquireVisibleWorkerLock();

      // Re-check visibility & enabled state after waiting on the lock.
      if (
        (typeof document !== "undefined" && document.visibilityState !== "visible") ||
        this.state?.kind !== "installed" ||
        !this.state.enabled
      ) {
        this.unloadWorker();
        throw new Error("Detector no longer active after lock");
      }

      const handle = await this.spawnWorker(backend);
      this.worker = handle;

      const isWarm = this.warmedUpTiers.has(backend);
      const warmupTimeout =
        this.testHooks.forceWarmupTimeoutMs ??
        (isWarm ? WARMUP_WARM_TIMEOUT_MS : WARMUP_COLD_TIMEOUT_MS);

      try {
        await this.sendRpc(
          handle,
          {
            type: "init",
            tier: backend,
            threads: backend === "gpu" ? 1 : computeCpuThreads(),
            cacheName: MELD_CACHE_NAME,
            ortWasmBasePath: MELD_MODEL_SPEC.ortWasmBasePath,
          },
          warmupTimeout,
        );
      } catch (err) {
        this.handleWorkerFailure(backend, err instanceof Error ? err.message : String(err));
        throw err;
      }

      this.warmedUpTiers.add(backend);
      if (this.state?.kind === "installed" && this.worker === handle) {
        this.emit({ ...this.state, backend, runtime: "ready" });
      }
    })();

    this.workerReadyPromise = boot.finally(() => {
      if (this.workerReadyPromise === boot) {
        this.workerReadyPromise = null;
      }
    });

    await boot;
    if (!this.worker) throw new Error("Worker unavailable after init");
    return this.worker;
  }

  async scoreParagraph(canonicalText: string): Promise<ScoreJobResult> {
    // Allow automatic step-down from Tier 1 (GPU) -> Tier 2 (CPU) once per call.
    for (let attempt = 0; attempt < 2; attempt++) {
      const handle = await this.ensureWorkerReady();
      const backend = handle.backend;
      const maxTokens =
        backend === "gpu" ? MELD_MODEL_SPEC.maxTokensGpu : MELD_MODEL_SPEC.maxTokensCpu;
      const watchdogMs =
        this.testHooks.forceWatchdogTimeoutMs ??
        (backend === "gpu" ? WATCHDOG_GPU_TIMEOUT_MS : WATCHDOG_CPU_TIMEOUT_MS);

      this.inFlightScore = true;
      try {
        const res = await this.sendRpc(
          handle,
          { type: "score", canonicalText, maxTokens },
          watchdogMs,
        );
        if (res.type !== "score-ok") {
          throw new Error(`Unexpected worker response: ${res.type}`);
        }
        this.inFlightScore = false;
        this.scheduleIdleUnload();

        // If tab became hidden while in-flight, terminate immediately now that the paragraph finished.
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          this.unloadWorker();
        }

        return {
          score: res.score,
          truncated: res.truncated,
          canonicalHotspots: res.canonicalHotspots,
          backend,
          maxTokens,
          ms: res.ms,
        };
      } catch (err) {
        this.inFlightScore = false;
        const msg = err instanceof Error ? err.message : String(err);
        // Only record a backend failure if the worker wasn't intentionally unloaded.
        if (msg !== "MELD worker unloaded" && msg !== "Tab is hidden") {
          this.handleWorkerFailure(backend, msg);
          if (
            attempt === 0 &&
            backend === "gpu" &&
            this.state?.kind === "installed" &&
            this.state.backend === "cpu" &&
            this.state.runtime !== "unavailable"
          ) {
            continue;
          }
        }
        throw err;
      }
    }
    throw new Error("MELD scoring failed on all eligible tiers");
  }
}

export const meldRuntime = new MeldRuntimeController();
