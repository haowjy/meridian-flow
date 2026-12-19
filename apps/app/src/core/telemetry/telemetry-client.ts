import type { TelemetryEvent } from "@meridian/contracts/telemetry";
import { apiFetch, type RequestAccount } from "@/client/api/http-client";
import { probeDeviceCapabilities } from "@/core/prose-check/device";

const MAX_BATCH_SIZE = 32;
const FLUSH_THRESHOLD = 16;
const MAX_QUEUE_SIZE = 64;
const FLUSH_DELAY_MS = 2_000;
const REQUEST_TIMEOUT_MS = 2_000;

interface TelemetryConfig {
  accountId: string | null;
  enabled: boolean;
  requestAccount?: RequestAccount | null;
}

let currentAccountId: string | null = null;
let currentRequestAccount: RequestAccount | null = null;
let telemetryEnabled = false;
let queue: TelemetryEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let visibilityBound = false;
const sessionStartedAccounts = new Set<string>();

function clearFlushTimer(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
}

function bindVisibilityFlush(): void {
  if (visibilityBound || typeof document === "undefined") return;
  visibilityBound = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      flushTelemetry({ keepalive: true });
    }
  });
}

function postBatch(
  accountId: string,
  requestAccount: RequestAccount | null,
  events: TelemetryEvent[],
  keepalive: boolean,
): void {
  if (events.length === 0) return;
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ accountId, events }),
    ...(keepalive ? { keepalive: true } : { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
  };
  void apiFetch("/api/m/e", init, requestAccount ?? undefined).catch(() => {
    // Telemetry is best-effort and never surfaces errors to writers.
  });
}

export function flushTelemetry(options?: { keepalive?: boolean }): void {
  clearFlushTimer();
  if (!telemetryEnabled || !currentAccountId || queue.length === 0) {
    queue = [];
    return;
  }
  const keepalive = Boolean(options?.keepalive);
  const accountId = currentAccountId;
  const requestAccount = currentRequestAccount;
  while (queue.length > 0) {
    const batch = queue.splice(0, MAX_BATCH_SIZE);
    postBatch(accountId, requestAccount, batch, keepalive);
  }
}

export function setTelemetryConfig(config: TelemetryConfig): void {
  bindVisibilityFlush();
  const accountChanged = currentAccountId !== config.accountId;
  if (accountChanged && telemetryEnabled && currentAccountId && queue.length > 0) {
    flushTelemetry();
  }
  currentAccountId = config.accountId;
  currentRequestAccount = config.requestAccount ?? null;
  telemetryEnabled = config.enabled;
  if (!telemetryEnabled || !currentAccountId || accountChanged) {
    clearFlushTimer();
    queue = [];
  }
}

export function trackTelemetry(event: TelemetryEvent): void {
  if (typeof window === "undefined" || !telemetryEnabled || !currentAccountId) return;
  if (queue.length >= MAX_QUEUE_SIZE) {
    queue.shift();
  }
  queue.push(event);
  if (queue.length >= FLUSH_THRESHOLD) {
    flushTelemetry();
    return;
  }
  if (flushTimer === null) {
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushTelemetry();
    }, FLUSH_DELAY_MS);
  }
}

export function bucketHardwareCores(cores: number | undefined): string {
  if (typeof cores !== "number" || !Number.isFinite(cores) || cores <= 0) return "unknown";
  if (cores <= 2) return "1-2";
  if (cores <= 4) return "3-4";
  if (cores <= 8) return "5-8";
  if (cores <= 16) return "9-16";
  return "17+";
}

export function bucketDeviceMemory(memoryGb: number | undefined): string {
  if (typeof memoryGb !== "number" || !Number.isFinite(memoryGb) || memoryGb <= 0) return "unknown";
  if (memoryGb < 4) return "<4";
  if (memoryGb < 8) return "4";
  if (memoryGb < 16) return "8";
  return "16+";
}

function viewportClassOf(width: number): "desktop" | "tablet" | "mobile" {
  if (width >= 1024) return "desktop";
  if (width >= 640) return "tablet";
  return "mobile";
}

export function emitAppSessionStartedOnce(input: { accountId: string; locale: string }): void {
  if (typeof window === "undefined" || !telemetryEnabled || currentAccountId !== input.accountId) {
    return;
  }
  if (sessionStartedAccounts.has(input.accountId)) return;
  sessionStartedAccounts.add(input.accountId);

  const locale = input.locale.slice(0, 16) || "en";
  const viewportClass = viewportClassOf(window.innerWidth);
  const coresBucket = bucketHardwareCores(
    typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined,
  );
  const memoryBucket = bucketDeviceMemory(
    typeof navigator !== "undefined"
      ? (navigator as { deviceMemory?: number }).deviceMemory
      : undefined,
  );

  if (!locale.toLowerCase().startsWith("en")) {
    trackTelemetry({
      event: "app_session_started",
      properties: {
        viewportClass,
        locale,
        meldCapability: "unsupported",
        meldUnsupportedReason: "language",
        coresBucket,
        memoryBucket,
      },
    });
    return;
  }

  void probeDeviceCapabilities()
    .then((caps) => {
      if (!telemetryEnabled || currentAccountId !== input.accountId) return;
      trackTelemetry({
        event: "app_session_started",
        properties: {
          viewportClass,
          locale,
          meldCapability: caps.kind === "unsupported" ? "unsupported" : caps.hasGpu ? "gpu" : "cpu",
          ...(caps.kind === "unsupported" ? { meldUnsupportedReason: caps.reason } : {}),
          coresBucket,
          memoryBucket,
        },
      });
    })
    .catch(() => {
      // Best-effort: never throw if capability probing fails.
    });
}
