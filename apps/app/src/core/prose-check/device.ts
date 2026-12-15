const FAILURES_STORAGE_KEY = "flow:meld-backend-failures";
const FAILURE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_TIER_FAILURES = 2;
const DIP_PROBE_TIMEOUT_MS = 2_000;

export type Backend = "gpu" | "cpu";

export type DeviceCapabilities =
  | { kind: "unsupported"; reason: "mobile" | "low_memory" | "no_fast_compute" }
  | { kind: "capable"; hasGpu: boolean };

type TierKey = "tier1" | "tier2";

type FailureRecord = {
  browserUa: string;
  tiers: Partial<Record<TierKey, { count: number; lastAt: number }>>;
};

const tierOf = (backend: Backend): TierKey => (backend === "gpu" ? "tier1" : "tier2");

function currentUa(): string {
  return typeof navigator !== "undefined" ? navigator.userAgent : "";
}

function readFailureRecord(): FailureRecord {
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

export function isBackendBlocked(backend: Backend, now = Date.now()): boolean {
  const entry = readFailureRecord().tiers[tierOf(backend)];
  if (!entry) return false;
  if (now - entry.lastAt > FAILURE_WINDOW_MS) return false;
  return entry.count >= MAX_TIER_FAILURES;
}

export function recordBackendFailure(backend: Backend, now = Date.now()): void {
  const rec = readFailureRecord();
  const tier = tierOf(backend);
  const prev = rec.tiers[tier];
  const count = prev && now - prev.lastAt <= FAILURE_WINDOW_MS ? prev.count + 1 : 1;
  rec.tiers[tier] = { count, lastAt: now };
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(FAILURES_STORAGE_KEY, JSON.stringify(rec));
  } catch {
    // Ignore storage errors.
  }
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
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches &&
    !window.matchMedia("(pointer: fine)").matches
  );
}

function isWebKitNonChromium(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg|OPR|Brave/i.test(ua);
}

let dipProbe: Promise<boolean> | null = null;

/**
 * Whether Tier 2 (multi-threaded WASM in the DIP frame) can run here. Loads the
 * frame over the network, so it runs only when Tier 1 can't serve: never on the
 * path of the quick system check when WebGPU is usable.
 */
export function hasDipFrame(): Promise<boolean> {
  if (typeof document === "undefined" || typeof window === "undefined") {
    return Promise.resolve(false);
  }
  // Safari WASM-in-a-worker deadlocks even at numThreads = 1 (see .context/CONTEXT.md).
  if (isWebKitNonChromium() || (navigator.hardwareConcurrency || 0) < 4) {
    return Promise.resolve(false);
  }
  dipProbe ??= new Promise<boolean>((resolve) => {
    const iframe = document.createElement("iframe");
    iframe.src = "/meld-worker-frame";
    iframe.style.display = "none";
    iframe.setAttribute("aria-hidden", "true");

    const finish = (isolated: boolean) => {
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
      if (data?.type === "meld-dip-ready") finish(Boolean(data.crossOriginIsolated));
    };
    const timer = setTimeout(() => finish(false), DIP_PROBE_TIMEOUT_MS);
    window.addEventListener("message", onMessage);
    document.body.appendChild(iframe);
  });
  return dipProbe;
}

export async function probeDeviceCapabilities(): Promise<DeviceCapabilities> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return { kind: "unsupported", reason: "no_fast_compute" };
  }
  if (isMobileBrowser()) return { kind: "unsupported", reason: "mobile" };
  const mem = (navigator as { deviceMemory?: number }).deviceMemory;
  if (typeof mem === "number" && mem < 4) return { kind: "unsupported", reason: "low_memory" };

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

  if (!hasGpu && !(await hasDipFrame())) {
    return { kind: "unsupported", reason: "no_fast_compute" };
  }
  return { kind: "capable", hasGpu };
}

/** Best tier not blocked by the failure record; probes the DIP frame only when Tier 1 can't serve. */
export async function selectBackend(
  caps: Extract<DeviceCapabilities, { kind: "capable" }>,
): Promise<Backend | null> {
  if (caps.hasGpu && !isBackendBlocked("gpu")) return "gpu";
  if (isBackendBlocked("cpu")) return null;
  return (await hasDipFrame()) ? "cpu" : null;
}
