import { countWords } from "@meridian/agent-edit/diff";
import {
  bucketDeviceMemory,
  bucketHardwareCores,
  trackTelemetry,
} from "@/core/telemetry/telemetry-client";
import { i18n } from "@/lib/i18n";
import { DEBUG_FEATURE_ALLOWED } from "../debug-gate";
import {
  type Backend,
  clearFailureRecord,
  type DeviceCapabilities,
  probeDeviceCapabilities,
  recordBackendFailure,
  selectBackend,
} from "./device";
import { scoreParagraphFake } from "./fake-scorer";
import type { CanonicalHotspot } from "./meld-math";
import {
  DEVICE_CHANGE_STORAGE_KEY,
  type DownloadErrorKind,
  downloadAndInstallModel,
  isModelInstalled,
  readMeldEnabled,
  removeInstalledModel,
  writeMeldEnabled,
} from "./meld-store";
import { MELD_MODEL_SPEC } from "./model-spec";
import type { DetectorState } from "./types";
import {
  ModelFilesMissingError,
  type StartOutcome,
  startWorker,
  WorkerCancelledError,
  type WorkerFailureKind,
  type WorkerSession,
} from "./worker-session";

type MeldFailureReason =
  | "adapter_null"
  | "device_lost"
  | "kernel"
  | "oom"
  | "worker_dead"
  | "timeout"
  | "unknown";

function classifyMeldFailureReason(message: string): MeldFailureReason {
  if (/device.?lost/i.test(message)) return "device_lost";
  if (/adapter/i.test(message)) return "adapter_null";
  if (/timeout|timed out/i.test(message)) return "timeout";
  if (/out of memory|\boom\b|allocation failed|memory/i.test(message)) return "oom";
  if (/worker error|dip worker|terminated|dead/i.test(message)) return "worker_dead";
  if (/kernel|shader|wgsl|onnx|session|\bep\b/i.test(message)) return "kernel";
  return "unknown";
}

function bucketInferMs(ms: number): string {
  if (ms < 50) return "<50ms";
  if (ms < 100) return "50-100ms";
  if (ms < 250) return "100-250ms";
  if (ms < 500) return "250-500ms";
  if (ms < 1000) return "500-1000ms";
  if (ms < 2000) return "1-2s";
  if (ms < 5000) return "2-5s";
  return "5s+";
}

function bucketWordCount(words: number): string {
  if (words < 50) return "<50";
  if (words < 100) return "50-99";
  if (words < 200) return "100-199";
  if (words < 400) return "200-399";
  return "400+";
}

const WARMUP_COLD_TIMEOUT_MS = 30_000;
const WARMUP_WARM_TIMEOUT_MS = 15_000;
const WATCHDOG_GPU_TIMEOUT_MS = 25_000;
const WATCHDOG_CPU_TIMEOUT_MS = 45_000;
const IDLE_UNLOAD_MS = 3 * 60 * 1000;
const HIDDEN_GRACE_MS = 5_000;

function isEnglishLocale(): boolean {
  return i18n.locale === "en";
}

function isFakeScorerEnabled(): boolean {
  if (!DEBUG_FEATURE_ALLOWED || typeof localStorage === "undefined") return false;
  try {
    return localStorage.getItem("flow:prose-check-fake") === "1";
  } catch {
    return false;
  }
}

type ScoreJobResult = {
  score: number;
  truncated: boolean;
  canonicalHotspots: CanonicalHotspot[];
  backend: Backend;
  maxTokens: number;
  ms: number;
  fake?: boolean;
};

type StartAttempt = { abort: AbortController; outcome: Promise<StartOutcome> };

function sameState(a: DetectorState | null, b: DetectorState): boolean {
  if (!a || a.kind !== b.kind) return false;
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
  for (const key of keys) if (ra[key] !== rb[key]) return false;
  return true;
}

function isTabVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * The tab's view of the device-level detector. Installed comes from the Cache
 * API and On/Off from `localStorage`; `refresh()` re-derives both whenever
 * another tab could have changed them. The worker itself is per tab, behind
 * the visible-tab Web Lock.
 */
class MeldRuntimeController {
  private state: DetectorState | null = null;
  private capabilities: DeviceCapabilities | null = null;
  private capabilitiesPromise: Promise<DeviceCapabilities> | null = null;
  private listeners = new Set<() => void>();
  private ready: Promise<void> | null = null;
  private refreshSeq = 0;

  private downloadAbort: AbortController | null = null;
  private downloadError: DownloadErrorKind | undefined;

  private session: WorkerSession | null = null;
  private start: StartAttempt | null = null;
  private warmedUp = new Set<Backend>();
  private sessionCold = true;
  /** The last failure's step-down, so a failed score can retry on the tier it chose. */
  private settling: Promise<void> = Promise.resolve();

  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private hiddenTimer: ReturnType<typeof setTimeout> | null = null;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.ready && typeof window !== "undefined") {
      this.ready = this.bootstrap();
    }
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DetectorState | null => this.state;

  isFake = (): boolean => isFakeScorerEnabled();

  private emit(next: DetectorState): void {
    if (sameState(this.state, next)) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  private async bootstrap(): Promise<void> {
    window.addEventListener("storage", (event) => {
      if (event.key === DEVICE_CHANGE_STORAGE_KEY) void this.refresh();
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.onTabHidden();
        return;
      }
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
      this.hiddenTimer = null;
      void this.refresh();
    });
    i18n.on("change", () => {
      void this.refresh();
    });
    await this.refresh();
  }

  /** Re-derives this tab's state from the locale, shared install, preference and failure record. */
  private async refresh(): Promise<void> {
    // The latest refresh wins: any later call, even one that returns early, discards this one.
    const seq = ++this.refreshSeq;
    if (!isEnglishLocale()) {
      this.downloadAbort?.abort();
      this.unloadWorker();
      this.emit({ kind: "unsupported", reason: "language", cached: false });
      return;
    }
    if (isFakeScorerEnabled()) {
      this.emit({
        kind: "installed",
        backend: "gpu",
        enabled: readMeldEnabled(),
        runtime: "idle",
      });
      return;
    }
    if (this.downloadAbort) return;
    if (!this.capabilities) {
      this.capabilitiesPromise ??= probeDeviceCapabilities();
      this.capabilities = await this.capabilitiesPromise;
    }
    const caps = this.capabilities;
    const installed = await isModelInstalled();
    const backend = caps.kind === "capable" ? await selectBackend(caps) : null;
    if (seq !== this.refreshSeq || this.downloadAbort) return;

    if (caps.kind === "unsupported") {
      this.unloadWorker();
      this.emit({ kind: "unsupported", reason: caps.reason, cached: installed });
      return;
    }
    if (!installed) {
      this.unloadWorker();
      this.emit(
        backend || this.downloadError
          ? {
              kind: "not_downloaded",
              backend: backend ?? (caps.hasGpu ? "gpu" : "cpu"),
              ...(this.downloadError ? { lastError: this.downloadError } : {}),
            }
          : { kind: "unsupported", reason: "no_fast_compute", cached: false },
      );
      return;
    }

    const enabled = readMeldEnabled();
    if (!enabled) this.unloadWorker();
    const cur = this.state;
    const live = this.session ?? this.start;
    if (enabled && live && cur?.kind === "installed") {
      this.emit({ ...cur, enabled });
      return;
    }
    this.emit({
      kind: "installed",
      backend: backend ?? (caps.hasGpu ? "gpu" : "cpu"),
      enabled,
      runtime: backend ? "idle" : "unavailable",
    });
  }

  download = (): void => {
    const cur = this.state;
    if (cur?.kind !== "not_downloaded" || this.downloadAbort) return;
    const backend = cur.backend;
    const abort = new AbortController();
    this.downloadAbort = abort;
    this.downloadError = undefined;
    this.emit({
      kind: "downloading",
      backend,
      receivedBytes: 0,
      totalBytes: MELD_MODEL_SPEC.totalBytes,
    });

    const startedAt = performance.now();
    void downloadAndInstallModel({
      signal: abort.signal,
      onProgress: (receivedBytes, totalBytes) => {
        if (this.downloadAbort !== abort || abort.signal.aborted) return;
        this.emit({ kind: "downloading", backend, receivedBytes, totalBytes });
      },
    }).then((outcome) => {
      if (this.downloadAbort === abort) this.downloadAbort = null;
      this.downloadError = outcome.ok || outcome.cancelled ? undefined : outcome.error;
      trackTelemetry({
        event: "meld_model_fetch",
        properties: {
          outcome: outcome.ok
            ? outcome.cached
              ? "cached"
              : "ok"
            : outcome.cancelled
              ? "cancelled"
              : outcome.error,
          durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
          backend,
        },
      });
      // The outcome, not the Cancel click, decides: an install published before
      // the abort landed is installed.
      void this.refresh();
    });
  };

  cancelDownload = (): void => {
    this.downloadAbort?.abort();
  };

  setEnabled = (on: boolean): void => {
    writeMeldEnabled(on);
    const cur = this.state;
    if (cur?.kind !== "installed") return;
    if (!on) this.unloadWorker();
    this.emit({ ...(this.state as typeof cur), enabled: on });
  };

  remove = async (): Promise<void> => {
    this.downloadAbort?.abort();
    this.unloadWorker();
    this.downloadError = undefined;
    await removeInstalledModel();
    await this.refresh();
  };

  retry = (): void => {
    clearFailureRecord();
    this.downloadError = undefined;
    const wasNotDownloaded = this.state?.kind === "not_downloaded";
    this.unloadWorker();
    void this.refresh().then(() => {
      if (wasNotDownloaded) this.download();
    });
  };

  /** Stops the worker on purpose (Off, hidden, Remove, view gone). Never recorded as a failure. */
  unloadWorker(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.idleTimer = null;
    this.hiddenTimer = null;
    this.start?.abort.abort();
    this.start = null;
    this.session?.dispose();
    this.session = null;
    const cur = this.state;
    if (cur?.kind === "installed" && (cur.runtime === "ready" || cur.runtime === "loading")) {
      this.emit({ ...cur, runtime: "idle" });
    }
  }

  private onTabHidden(): void {
    // A hidden tab never waits on the lock or warms up.
    if (this.start) {
      this.unloadWorker();
      return;
    }
    if (!this.session) return;
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = setTimeout(() => {
      this.hiddenTimer = null;
      if (!isTabVisible()) this.unloadWorker();
    }, HIDDEN_GRACE_MS);
  }

  private scheduleIdleUnload(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.unloadWorker();
    }, IDLE_UNLOAD_MS);
  }

  /** A ready session failed (watchdog, worker error, device lost): record it and step down. */
  private failSession(
    session: WorkerSession,
    reason: string,
    stage: "score" | "device_lost" = "score",
  ): Promise<void> {
    if (this.session !== session) return this.settling;
    console.warn(`[prose-check] ${session.backend} worker failure:`, reason);
    this.session = null;
    session.dispose();
    this.settling = this.settleFailure(session.backend).then((nextBackend) => {
      trackTelemetry({
        event: "meld_fail",
        properties: {
          stage,
          reason: stage === "device_lost" ? "device_lost" : classifyMeldFailureReason(reason),
          backend: session.backend,
          fallbackTo: session.backend === "gpu" && nextBackend === "cpu" ? "cpu" : "none",
        },
      });
    });
    return this.settling;
  }

  private async settleFailure(backend: Backend): Promise<Backend | null> {
    recordBackendFailure(backend);
    const caps = this.capabilities;
    if (caps?.kind !== "capable") return null;
    const next = await selectBackend(caps);
    const cur = this.state;
    if (cur?.kind !== "installed" || this.session || this.start) return next;
    this.emit(
      next
        ? { ...cur, backend: next, runtime: "idle" }
        : { ...cur, backend, runtime: "unavailable" },
    );
    return next;
  }

  private async beginStart(abort: AbortController): Promise<StartOutcome> {
    const caps = this.capabilities;
    const cur = this.state;
    if (caps?.kind !== "capable" || cur?.kind !== "installed" || !cur.enabled) {
      return { kind: "cancelled" };
    }
    const backend = await selectBackend(caps);
    const now = this.state;
    if (abort.signal.aborted || now?.kind !== "installed" || !now.enabled) {
      return { kind: "cancelled" };
    }
    if (!backend) {
      this.emit({ ...now, runtime: "unavailable" });
      return { kind: "cancelled" };
    }
    this.emit({ ...now, backend, runtime: "loading" });
    const warmup = this.warmedUp.has(backend) ? WARMUP_WARM_TIMEOUT_MS : WARMUP_COLD_TIMEOUT_MS;
    const outcome = await startWorker(backend, abort.signal, warmup);
    if (outcome.kind === "ready" && abort.signal.aborted) {
      outcome.session.dispose();
      return { kind: "cancelled" };
    }
    if (this.start?.abort !== abort) return outcome;
    this.start = null;

    switch (outcome.kind) {
      case "ready": {
        const session = outcome.session;
        this.session = session;
        this.sessionCold = true;
        session.onFailure = (reason: string, kind: WorkerFailureKind) =>
          void this.failSession(session, reason, kind === "device_lost" ? "device_lost" : "score");
        this.warmedUp.add(backend);
        trackTelemetry({
          event: "meld_init",
          properties: {
            epRequested: backend,
            epUsed: backend,
            ortEntry: outcome.ortEntry,
            webgpuOk: caps.hasGpu,
            shaderF16: caps.hasGpu,
            crossOriginIsolated: outcome.crossOriginIsolated,
            coresBucket: bucketHardwareCores(
              typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined,
            ),
            memoryBucket: bucketDeviceMemory(
              typeof navigator !== "undefined"
                ? (navigator as { deviceMemory?: number }).deviceMemory
                : undefined,
            ),
            initMs: outcome.initMs,
          },
        });
        const settled = this.state;
        if (settled?.kind === "installed") this.emit({ ...settled, backend, runtime: "ready" });
        this.scheduleIdleUnload();
        break;
      }
      case "cancelled":
        break;
      case "files_missing":
        await this.refresh();
        break;
      case "failed": {
        console.warn(`[prose-check] ${backend} worker failed to start:`, outcome.reason);
        const nextBackend = await this.settleFailure(backend);
        trackTelemetry({
          event: "meld_fail",
          properties: {
            stage: "init",
            reason: classifyMeldFailureReason(outcome.reason),
            backend,
            fallbackTo: backend === "gpu" && nextBackend === "cpu" ? "cpu" : "none",
          },
        });
        break;
      }
    }
    return outcome;
  }

  private async ensureSession(): Promise<WorkerSession> {
    if (this.session) return this.session;
    if (!this.start) {
      const abort = new AbortController();
      const outcome = this.beginStart(abort).finally(() => {
        if (this.start?.abort === abort) this.start = null;
      });
      this.start = { abort, outcome };
    }
    const outcome = await this.start.outcome;
    switch (outcome.kind) {
      case "ready":
        return outcome.session;
      case "cancelled":
        throw new WorkerCancelledError();
      case "files_missing":
        throw new ModelFilesMissingError("MELD model files missing");
      case "failed":
        throw new Error(outcome.reason);
    }
  }

  /** Throws `WorkerCancelledError` when stopped on purpose; any other error is a real failure. */
  async scoreParagraph(canonicalText: string): Promise<ScoreJobResult> {
    if (DEBUG_FEATURE_ALLOWED && isFakeScorerEnabled()) {
      // A task boundary, like the worker's postMessage: resolving in a microtask lets the
      // scheduler's results flush re-enter React's render loop on a large paste.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return scoreParagraphFake(canonicalText);
    }
    // One automatic step-down from Tier 1 to Tier 2 per call.
    for (let attempt = 0; ; attempt++) {
      const session = await this.ensureSession();
      const backend = session.backend;
      const maxTokens =
        backend === "gpu" ? MELD_MODEL_SPEC.maxTokensGpu : MELD_MODEL_SPEC.maxTokensCpu;
      const watchdogMs = backend === "gpu" ? WATCHDOG_GPU_TIMEOUT_MS : WATCHDOG_CPU_TIMEOUT_MS;
      if (this.idleTimer) clearTimeout(this.idleTimer);
      try {
        const res = await session.rpc({ type: "score", canonicalText, maxTokens }, watchdogMs);
        if (res.type !== "score-ok") throw new Error(`Unexpected worker response: ${res.type}`);
        if (this.session === session) {
          this.scheduleIdleUnload();
          // Hidden while this paragraph ran: stop now that it finished.
          if (!isTabVisible()) this.unloadWorker();
        }
        const cold = this.sessionCold;
        this.sessionCold = false;
        trackTelemetry({
          event: "meld_infer",
          properties: {
            cold,
            msBucket: bucketInferMs(res.ms),
            backend,
            wordCountBucket: bucketWordCount(countWords(canonicalText)),
          },
        });
        return {
          score: res.score,
          truncated: res.truncated,
          canonicalHotspots: res.canonicalHotspots,
          backend,
          maxTokens,
          ms: res.ms,
        };
      } catch (err) {
        if (err instanceof WorkerCancelledError) throw err;
        // No-op when the session already reported this failure itself (device lost, worker error).
        await this.failSession(session, err instanceof Error ? err.message : String(err));
        const cur = this.state;
        if (
          attempt === 0 &&
          backend === "gpu" &&
          cur?.kind === "installed" &&
          cur.backend === "cpu" &&
          cur.runtime === "idle"
        ) {
          continue;
        }
        throw err;
      }
    }
  }
}

export const meldRuntime = new MeldRuntimeController();
