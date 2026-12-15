import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DEBUG_FEATURE_ALLOWED } from "@/core/debug-gate";
import type {
  CheckBlock,
  DetectorState,
  DocumentCheck,
  LocalDetector,
  ParagraphCheckResult,
} from "@/core/prose-check";

export const DEV_FAKE_STORAGE_KEY = "flow:prose-check-fake";

export type DevFakePreset =
  | "ready-gpu"
  | "ready-no-flags"
  | "cpu-scanning"
  | "cpu-paused"
  | "not-downloaded-gpu"
  | "not-downloaded-cpu"
  | "downloading"
  | "off"
  | "stopped"
  | "error-storage"
  | "error-network"
  | "unsupported"
  | "unsupported-cached";

type DevFakeStoreState = {
  enabled: boolean;
  preset: DevFakePreset;
  detector: DetectorState;
  scanMode: "done" | "scanning" | "paused";
  scanDone: number;
  scanTotal: number;
  noFlags: boolean;
  ignored: ReadonlyMap<string, ReadonlySet<string>>;
};

const TOTAL_BYTES = 553 * 1024 * 1024;
const MIN_WORDS = 40;

function readInitialFakeEnabled(): boolean {
  if (!DEBUG_FEATURE_ALLOWED || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DEV_FAKE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function stateForPreset(preset: DevFakePreset, enabled: boolean): DevFakeStoreState {
  const ignored = new Map<string, Set<string>>();
  switch (preset) {
    case "ready-gpu":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "gpu", enabled: true, runtime: "ready" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "ready-no-flags":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "gpu", enabled: true, runtime: "ready" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: true,
        ignored,
      };
    case "cpu-scanning":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "cpu", enabled: true, runtime: "ready" },
        scanMode: "scanning",
        scanDone: 11,
        scanTotal: 19,
        noFlags: false,
        ignored,
      };
    case "cpu-paused":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "cpu", enabled: true, runtime: "ready" },
        scanMode: "paused",
        scanDone: 11,
        scanTotal: 19,
        noFlags: false,
        ignored,
      };
    case "not-downloaded-gpu":
      return {
        enabled,
        preset,
        detector: { kind: "not_downloaded", backend: "gpu" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "not-downloaded-cpu":
      return {
        enabled,
        preset,
        detector: { kind: "not_downloaded", backend: "cpu" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "downloading":
      return {
        enabled,
        preset,
        detector: {
          kind: "downloading",
          backend: "gpu",
          receivedBytes: Math.round(TOTAL_BYTES * 0.42),
          totalBytes: TOTAL_BYTES,
        },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "off":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "gpu", enabled: false, runtime: "idle" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "stopped":
      return {
        enabled,
        preset,
        detector: { kind: "installed", backend: "gpu", enabled: true, runtime: "unavailable" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "error-storage":
      return {
        enabled,
        preset,
        detector: { kind: "not_downloaded", backend: "gpu", lastError: "storage" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "error-network":
      return {
        enabled,
        preset,
        detector: { kind: "not_downloaded", backend: "gpu", lastError: "network" },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "unsupported":
      return {
        enabled,
        preset,
        detector: { kind: "unsupported", reason: "no_fast_compute", cached: false },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
    case "unsupported-cached":
      return {
        enabled,
        preset,
        detector: { kind: "unsupported", reason: "no_fast_compute", cached: true },
        scanMode: "done",
        scanDone: 0,
        scanTotal: 0,
        noFlags: false,
        ignored,
      };
  }
}

let storeState: DevFakeStoreState = stateForPreset("ready-gpu", readInitialFakeEnabled());
const listeners = new Set<() => void>();
let downloadTimer: ReturnType<typeof setInterval> | null = null;

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return storeState;
}

function clearDownloadTimer() {
  if (downloadTimer !== null) {
    clearInterval(downloadTimer);
    downloadTimer = null;
  }
}

export function setDevFakeEnabled(enabled: boolean, preset?: DevFakePreset) {
  if (!DEBUG_FEATURE_ALLOWED) return;
  clearDownloadTimer();
  if (typeof window !== "undefined") {
    try {
      if (enabled) window.localStorage.setItem(DEV_FAKE_STORAGE_KEY, "1");
      else window.localStorage.removeItem(DEV_FAKE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  storeState = preset ? stateForPreset(preset, enabled) : { ...storeState, enabled };
  emit();
}

export function setDevFakePreset(preset: DevFakePreset) {
  if (!DEBUG_FEATURE_ALLOWED) return;
  clearDownloadTimer();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(DEV_FAKE_STORAGE_KEY, "1");
    } catch {
      // Ignore storage errors
    }
  }
  storeState = stateForPreset(preset, true);
  emit();
}

export function useDevFakeEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => storeState.enabled,
    () => false,
  );
}

function startFakeDownload() {
  clearDownloadTimer();
  const backend = storeState.detector.kind === "unsupported" ? "gpu" : storeState.detector.backend;
  let pct = 8;
  storeState = {
    ...storeState,
    preset: "downloading",
    detector: {
      kind: "downloading",
      backend,
      receivedBytes: Math.round((TOTAL_BYTES * pct) / 100),
      totalBytes: TOTAL_BYTES,
    },
  };
  emit();
  downloadTimer = setInterval(() => {
    pct += 18;
    if (pct >= 100) {
      clearDownloadTimer();
      storeState = {
        ...storeState,
        preset: "ready-gpu",
        detector: { kind: "installed", backend, enabled: true, runtime: "ready" },
        scanMode: "done",
      };
      emit();
      return;
    }
    storeState = {
      ...storeState,
      detector: {
        kind: "downloading",
        backend,
        receivedBytes: Math.round((TOTAL_BYTES * pct) / 100),
        totalBytes: TOTAL_BYTES,
      },
    };
    emit();
  }, 350);
}

function cancelFakeDownload() {
  clearDownloadTimer();
  const backend = storeState.detector.kind === "unsupported" ? "gpu" : storeState.detector.backend;
  storeState = {
    ...storeState,
    preset: backend === "cpu" ? "not-downloaded-cpu" : "not-downloaded-gpu",
    detector: { kind: "not_downloaded", backend },
  };
  emit();
}

function setFakeEnabled(on: boolean) {
  if (storeState.detector.kind !== "installed") return;
  storeState = {
    ...storeState,
    preset: on ? "ready-gpu" : "off",
    detector: {
      ...storeState.detector,
      enabled: on,
      runtime: on ? "ready" : "idle",
    },
  };
  emit();
}

async function removeFakeCache() {
  clearDownloadTimer();
  if (storeState.detector.kind === "unsupported") {
    storeState = {
      ...storeState,
      preset: "unsupported",
      detector: { ...storeState.detector, cached: false },
    };
  } else {
    const backend = storeState.detector.backend;
    storeState = {
      ...storeState,
      preset: backend === "cpu" ? "not-downloaded-cpu" : "not-downloaded-gpu",
      detector: { kind: "not_downloaded", backend },
    };
  }
  emit();
}

function retryFake() {
  if (storeState.detector.kind === "not_downloaded") {
    startFakeDownload();
    return;
  }
  if (storeState.detector.kind === "installed") {
    storeState = {
      ...storeState,
      preset: "ready-gpu",
      detector: { ...storeState.detector, enabled: true, runtime: "ready" },
    };
    emit();
  }
}

function pauseFake() {
  if (storeState.scanMode !== "scanning") return;
  storeState = { ...storeState, preset: "cpu-paused", scanMode: "paused" };
  emit();
}

function resumeFake() {
  if (storeState.scanMode !== "paused") return;
  storeState = { ...storeState, preset: "cpu-scanning", scanMode: "scanning" };
  emit();
}

function ignoreFakeFinding(blockId: string, findingId: string) {
  const next = new Map(storeState.ignored);
  const existing = new Set(next.get(blockId) ?? []);
  existing.add(findingId);
  next.set(blockId, existing);
  storeState = { ...storeState, ignored: next };
  emit();
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/** Picks a realistic phrase window inside `text` that never touches `\n`. */
function pickPhraseSpan(text: string, fraction: number): { start: number; end: number } | null {
  const cleanLength = text.length;
  if (cleanLength < 24) return null;
  const targetStart = Math.floor(cleanLength * fraction);
  let start = targetStart;
  while (start > 0 && !/\s/.test(text[start - 1] ?? "")) start -= 1;
  while (start < cleanLength && /\s/.test(text[start] ?? "")) start += 1;
  let end = Math.min(cleanLength, start + 38);
  while (end < cleanLength && !/\s/.test(text[end] ?? "")) end += 1;
  // Never span across a newline (hard_break)
  const nl = text.indexOf("\n", start);
  if (nl >= 0 && nl < end) end = nl;
  const excerpt = text.slice(start, end).trim();
  if (excerpt.length < 6) return null;
  return { start, end: start + excerpt.length };
}

function simpleHash(text: string): string {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

const FIXED_PROFILES: ReadonlyArray<{
  pAi: number;
  score: number;
  band: "low" | "moderate" | "high";
}> = [
  { pAi: 0.14, score: -1.8, band: "low" },
  { pAi: 0.84, score: 1.66, band: "high" },
  { pAi: 0.61, score: 0.45, band: "moderate" },
  { pAi: 0.81, score: 1.45, band: "high" },
  { pAi: 0.19, score: -1.45, band: "low" },
];

if (DEBUG_FEATURE_ALLOWED && typeof window !== "undefined") {
  (
    window as unknown as {
      __flowProseCheckDev?: {
        enable: (preset?: DevFakePreset) => void;
        disable: () => void;
        isEnabled: () => boolean;
        setPreset: (preset: DevFakePreset) => void;
        getPreset: () => DevFakePreset;
        presets: readonly DevFakePreset[];
      };
    }
  ).__flowProseCheckDev = {
    enable: (preset) => setDevFakeEnabled(true, preset),
    disable: () => setDevFakeEnabled(false),
    isEnabled: () => storeState.enabled,
    setPreset: setDevFakePreset,
    getPreset: () => storeState.preset,
    presets: [
      "ready-gpu",
      "ready-no-flags",
      "cpu-scanning",
      "cpu-paused",
      "not-downloaded-gpu",
      "not-downloaded-cpu",
      "downloading",
      "off",
      "stopped",
      "error-storage",
      "error-network",
      "unsupported",
      "unsupported-cached",
    ],
  };
}

export function useDevFakeLocalDetector(): LocalDetector | null {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo<LocalDetector>(
    () => ({
      state: snap.detector,
      download: startFakeDownload,
      cancelDownload: cancelFakeDownload,
      setEnabled: setFakeEnabled,
      remove: removeFakeCache,
      retry: retryFake,
    }),
    [snap.detector],
  );
}

const EMPTY_RESULTS: ReadonlyMap<string, ParagraphCheckResult> = new Map();

export function useDevFakeDocumentCheck(input: {
  viewKey: string | null;
  blocks: readonly CheckBlock[];
  editedBlockId: string | null;
  visibleBlockIds: readonly string[];
}): DocumentCheck {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [staleBlocks, setStaleBlocks] = useState<ReadonlySet<string>>(() => new Set());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  // Reset stale timers on viewKey change (document or Original <-> Draft switch)
  useEffect(() => {
    for (const timer of timersRef.current.values()) clearTimeout(timer);
    timersRef.current.clear();
    setStaleBlocks(new Set());
  }, [input.viewKey]);

  // Simulate 1.2s re-score debounce when a block is edited
  useEffect(() => {
    const edited = input.editedBlockId;
    if (!edited) return;
    setStaleBlocks((prev) => {
      const next = new Set(prev);
      next.add(edited);
      return next;
    });
    const prior = timersRef.current.get(edited);
    if (prior) clearTimeout(prior);
    const timer = setTimeout(() => {
      timersRef.current.delete(edited);
      setStaleBlocks((prev) => {
        if (!prev.has(edited)) return prev;
        const next = new Set(prev);
        next.delete(edited);
        return next;
      });
    }, 1200);
    timersRef.current.set(edited, timer);
  }, [input.editedBlockId, input.blocks]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const ignore = useCallback((blockId: string, findingId: string) => {
    ignoreFakeFinding(blockId, findingId);
  }, []);

  return useMemo<DocumentCheck>(() => {
    if (
      !input.viewKey ||
      snap.detector.kind !== "installed" ||
      !snap.detector.enabled ||
      snap.detector.runtime === "unavailable"
    ) {
      return {
        status: { kind: "off" },
        backend: null,
        results: EMPTY_RESULTS,
        pause: pauseFake,
        resume: resumeFake,
        ignore,
      };
    }

    const backend = snap.detector.backend;
    const isCpuScan = snap.scanMode === "scanning" || snap.scanMode === "paused";
    const results = new Map<string, ParagraphCheckResult>();
    let eligibleIdx = 0;

    for (const block of input.blocks) {
      const wordCount = countWords(block.text);
      const textHash = simpleHash(block.text);
      if (wordCount < MIN_WORDS) {
        results.set(block.blockId, {
          blockId: block.blockId,
          textHash,
          wordCount,
          status: "too_short",
          findings: [],
        });
        continue;
      }

      const idx = eligibleIdx;
      eligibleIdx += 1;

      if (staleBlocks.has(block.blockId)) {
        results.set(block.blockId, {
          blockId: block.blockId,
          textHash,
          wordCount,
          status: "stale",
          findings: [],
        });
        continue;
      }

      if (isCpuScan && idx === 3) {
        results.set(block.blockId, {
          blockId: block.blockId,
          textHash,
          wordCount,
          status: snap.scanMode === "scanning" ? "scoring" : "queued",
          findings: [],
        });
        continue;
      }
      if (isCpuScan && idx >= 4) {
        results.set(block.blockId, {
          blockId: block.blockId,
          textHash,
          wordCount,
          status: "queued",
          findings: [],
        });
        continue;
      }

      const profile = snap.noFlags
        ? FIXED_PROFILES[0]
        : FIXED_PROFILES[idx % FIXED_PROFILES.length];
      const ignoredForBlock = snap.ignored.get(block.blockId);
      const findings = [];

      if (profile.pAi >= 0.5) {
        const span = pickPhraseSpan(block.text, 0.28);
        if (span) {
          const findingId = `${block.blockId}:span-0`;
          if (!ignoredForBlock?.has(findingId)) {
            findings.push({
              id: findingId,
              start: span.start,
              end: span.end,
              excerpt: block.text.slice(span.start, span.end),
              label: profile.band === "high" ? "High phrasing signal" : "Elevated phrasing signal",
              strength: profile.score,
            });
          }
        }
      }

      results.set(block.blockId, {
        blockId: block.blockId,
        textHash,
        wordCount,
        status: "scored",
        meld: {
          modelVersion: "meld-v2-q4f16-r1",
          maxTokens: backend === "cpu" ? 256 : 512,
          truncated: backend === "cpu" && wordCount > 180,
          score: profile.score,
          pAi: profile.pAi,
          band: profile.band,
        },
        findings,
      });
    }

    const status: DocumentCheck["status"] =
      snap.scanMode === "scanning"
        ? { kind: "scanning", done: snap.scanDone, total: snap.scanTotal }
        : snap.scanMode === "paused"
          ? { kind: "paused", done: snap.scanDone, total: snap.scanTotal }
          : { kind: "done" };

    return {
      status,
      backend,
      results,
      pause: pauseFake,
      resume: resumeFake,
      ignore,
    };
  }, [
    ignore,
    input.blocks,
    input.viewKey,
    snap.detector,
    snap.ignored,
    snap.noFlags,
    snap.scanDone,
    snap.scanMode,
    snap.scanTotal,
    staleBlocks,
  ]);
}
