import { useMemo, useSyncExternalStore } from "react";
import { DEBUG_FEATURE_ALLOWED } from "@/core/debug-gate";
import type {
  CheckBlock,
  DetectorState,
  DocumentCheck,
  DocumentCheckInput,
  DocumentCheckSource,
  LocalDetector,
  ParagraphCheckResult,
} from "@/core/prose-check";
import { DocumentCheckSeats, MELD_DOWNLOAD_MB } from "@/core/prose-check";

export const DEV_FAKE_STORAGE_KEY = "flow:prose-check-fake";
const DEV_FAKE_IGNORED_STORAGE_KEY = "flow:prose-check-fake-ignored";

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

const TOTAL_BYTES = MELD_DOWNLOAD_MB * 1_000_000;
const MIN_WORDS = 40;

function readInitialFakeEnabled(): boolean {
  if (!DEBUG_FEATURE_ALLOWED || typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DEV_FAKE_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function fakeTextHash(text: string): string {
  const normalized = text.trim().replace(/\s+/g, " ");
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function readFakeIgnored(): ReadonlyMap<string, ReadonlySet<string>> {
  const result = new Map<string, Set<string>>();
  if (!DEBUG_FEATURE_ALLOWED || typeof window === "undefined") return result;
  try {
    const raw = window.localStorage.getItem(DEV_FAKE_IGNORED_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [hash, keys] of Object.entries(parsed)) {
      if (Array.isArray(keys) && keys.length > 0) {
        result.set(hash, new Set(keys.filter((k): k is string => typeof k === "string")));
      }
    }
  } catch {
    // Ignore malformed dev storage.
  }
  return result;
}

function writeFakeIgnored(map: ReadonlyMap<string, ReadonlySet<string>>): void {
  if (!DEBUG_FEATURE_ALLOWED || typeof window === "undefined") return;
  try {
    if (map.size === 0) {
      window.localStorage.removeItem(DEV_FAKE_IGNORED_STORAGE_KEY);
      return;
    }
    const obj: Record<string, string[]> = {};
    for (const [hash, keys] of map) {
      if (keys.size > 0) obj[hash] = [...keys];
    }
    window.localStorage.setItem(DEV_FAKE_IGNORED_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore storage write errors.
  }
}

function stateForPreset(preset: DevFakePreset, enabled: boolean): DevFakeStoreState {
  const ignored = readFakeIgnored();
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

// Created on first use, so a production build (where nothing calls in) keeps none of it.
let current: DevFakeStoreState | null = null;
function store(): DevFakeStoreState {
  current ??= stateForPreset("ready-gpu", readInitialFakeEnabled());
  return current;
}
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
  return store();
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
  current = preset ? stateForPreset(preset, enabled) : { ...store(), enabled };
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
  current = stateForPreset(preset, true);
  emit();
}

export function useDevFakeEnabled(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => store().enabled,
    () => false,
  );
}

function startFakeDownload() {
  const { detector } = store();
  clearDownloadTimer();
  const backend = detector.kind === "unsupported" ? "gpu" : detector.backend;
  let pct = 8;
  current = {
    ...store(),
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
      current = {
        ...store(),
        preset: "ready-gpu",
        detector: { kind: "installed", backend, enabled: true, runtime: "ready" },
        scanMode: "done",
      };
      emit();
      return;
    }
    current = {
      ...store(),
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
  const { detector } = store();
  clearDownloadTimer();
  const backend = detector.kind === "unsupported" ? "gpu" : detector.backend;
  current = {
    ...store(),
    preset: backend === "cpu" ? "not-downloaded-cpu" : "not-downloaded-gpu",
    detector: { kind: "not_downloaded", backend },
  };
  emit();
}

function setFakeEnabled(on: boolean) {
  const { detector } = store();
  if (detector.kind !== "installed") return;
  current = {
    ...store(),
    preset: on ? "ready-gpu" : "off",
    detector: {
      ...detector,
      enabled: on,
      runtime: on ? "ready" : "idle",
    },
  };
  emit();
}

async function removeFakeCache() {
  const { detector } = store();
  clearDownloadTimer();
  if (detector.kind === "unsupported") {
    current = {
      ...store(),
      preset: "unsupported",
      detector: { ...detector, cached: false },
    };
  } else {
    const backend = detector.backend;
    current = {
      ...store(),
      preset: backend === "cpu" ? "not-downloaded-cpu" : "not-downloaded-gpu",
      detector: { kind: "not_downloaded", backend },
    };
  }
  emit();
}

function retryFake() {
  const { detector } = store();
  if (detector.kind === "not_downloaded") {
    startFakeDownload();
    return;
  }
  if (detector.kind === "installed") {
    current = {
      ...store(),
      preset: "ready-gpu",
      detector: { ...detector, enabled: true, runtime: "ready" },
    };
    emit();
  }
}

function pauseFake() {
  if (store().scanMode !== "scanning") return;
  current = { ...store(), preset: "cpu-paused", scanMode: "paused" };
  emit();
}

function resumeFake() {
  if (store().scanMode !== "paused") return;
  current = { ...store(), preset: "cpu-scanning", scanMode: "scanning" };
  emit();
}

function addFakeIgnored(updates: ReadonlyMap<string, readonly string[]>) {
  if (updates.size === 0) return;
  const next = new Map<string, Set<string>>();
  for (const [hash, keys] of store().ignored) next.set(hash, new Set(keys));
  let changed = false;
  for (const [hash, added] of updates) {
    let set = next.get(hash);
    if (!set) {
      set = new Set();
      next.set(hash, set);
    }
    const before = set.size;
    for (const key of added) set.add(key);
    if (set.size > before) changed = true;
  }
  if (!changed) return;
  writeFakeIgnored(next);
  current = { ...store(), ignored: next };
  emit();
}

function clearFakeIgnored(hashes: readonly string[]) {
  if (hashes.length === 0) return;
  const next = new Map<string, Set<string>>();
  for (const [hash, keys] of store().ignored) next.set(hash, new Set(keys));
  let changed = false;
  for (const hash of hashes) {
    if (next.delete(hash)) changed = true;
  }
  if (!changed) return;
  writeFakeIgnored(next);
  current = { ...store(), ignored: next };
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
    isEnabled: () => store().enabled,
    setPreset: setDevFakePreset,
    getPreset: () => store().preset,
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
const FAKE_STALE_MS = 1_200;

let fakeSource: DocumentCheckSource | null = null;

/** Stand-in for the scheduler with the same claim/read contract. */
export function devFakeDocumentCheck(): DocumentCheckSource {
  fakeSource ??= createFakeDocumentCheck();
  return fakeSource;
}

function createFakeDocumentCheck(): DocumentCheckSource {
  let input: DocumentCheckInput | null = null;
  const seats = new DocumentCheckSeats(() => {
    input = null;
    clearStale();
    recompute();
  });
  const stale = new Map<string, ReturnType<typeof setTimeout>>();
  const docListeners = new Set<() => void>();
  let prior = new Map<
    string,
    { text: string; idx: number; stale: boolean; result: ParagraphCheckResult }
  >();
  let priorStore: DevFakeStoreState | null = null;
  let snapshot: DocumentCheck = offSnapshot();

  function ignore(blockId: string, findingId: string): void {
    const block = input?.blocks.find((b) => b.blockId === blockId);
    if (!block) return;
    const key = findingId.slice(blockId.length + 1);
    addFakeIgnored(new Map([[fakeTextHash(block.text), [key]]]));
  }

  function ignoreAll(blockIds: readonly string[]): void {
    if (!input) return;
    const blockById = new Map(input.blocks.map((b) => [b.blockId, b]));
    const grouped = new Map<string, Set<string>>();
    for (const blockId of blockIds) {
      const block = blockById.get(blockId);
      const res = snapshot.results.get(blockId);
      if (!block || !res || res.findings.length === 0) continue;
      const hash = fakeTextHash(block.text);
      let keys = grouped.get(hash);
      if (!keys) {
        keys = new Set();
        grouped.set(hash, keys);
      }
      for (const f of res.findings) keys.add(f.id.slice(blockId.length + 1));
    }
    const updates = new Map<string, readonly string[]>();
    for (const [hash, keys] of grouped) updates.set(hash, [...keys]);
    addFakeIgnored(updates);
  }

  function restoreAll(): void {
    if (!input) return;
    clearFakeIgnored(input.blocks.map((b) => fakeTextHash(b.text)));
  }

  function offSnapshot(): DocumentCheck {
    return {
      status: { kind: "off" },
      backend: null,
      results: EMPTY_RESULTS,
      pause: pauseFake,
      resume: resumeFake,
      ignore,
      ignoreAll,
      restoreAll,
    };
  }

  function clearStale(): void {
    for (const timer of stale.values()) clearTimeout(timer);
    stale.clear();
  }

  function recompute(): void {
    const next = compute();
    if (next === snapshot) return;
    snapshot = next;
    for (const listener of docListeners) listener();
  }

  function compute(): DocumentCheck {
    const snap = store();
    if (
      !input ||
      snap.detector.kind !== "installed" ||
      !snap.detector.enabled ||
      snap.detector.runtime === "unavailable"
    ) {
      prior = new Map();
      priorStore = snap;
      return snapshot.status.kind === "off" ? snapshot : offSnapshot();
    }
    const backend = snap.detector.backend;
    const storeChanged = priorStore !== snap;
    priorStore = snap;
    const nextPrior = new Map<
      string,
      { text: string; idx: number; stale: boolean; result: ParagraphCheckResult }
    >();
    const results = new Map<string, ParagraphCheckResult>();
    let changed = storeChanged || snapshot.status.kind === "off";
    let eligibleIdx = 0;
    for (const block of input.blocks) {
      const was = prior.get(block.blockId);
      const sameText = was?.text === block.text;
      const short = sameText && was ? was.idx < 0 : countWords(block.text) < MIN_WORDS;
      const idx = short ? -1 : eligibleIdx++;
      const isStale = stale.has(block.blockId);
      // A stale result doesn't depend on the text, so typing in a stale paragraph changes nothing.
      const reusable = was && was.idx === idx && was.stale === isStale && (sameText || isStale);
      const result =
        !storeChanged && reusable ? was.result : fakeResult(block, idx, isStale, snap, backend);
      if (result !== was?.result) changed = true;
      nextPrior.set(block.blockId, { text: block.text, idx, stale: isStale, result });
      results.set(block.blockId, result);
    }
    if (prior.size !== nextPrior.size) changed = true;
    prior = nextPrior;
    if (!changed) return snapshot;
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
      ignoreAll,
      restoreAll,
    };
  }

  function update(next: DocumentCheckInput): void {
    if (input?.viewKey !== next.viewKey) clearStale();
    const edited = next.editedBlockId;
    const before = input?.blocks.find((b) => b.blockId === edited)?.text;
    const after = next.blocks.find((b) => b.blockId === edited)?.text;
    input = next;
    if (edited && before !== undefined && before !== after) {
      const timer = stale.get(edited);
      if (timer) clearTimeout(timer);
      stale.set(
        edited,
        setTimeout(() => {
          stale.delete(edited);
          recompute();
        }, FAKE_STALE_MS),
      );
    }
    recompute();
  }

  subscribe(recompute);

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key !== DEV_FAKE_IGNORED_STORAGE_KEY) return;
      current = { ...store(), ignored: readFakeIgnored() };
      emit();
    });
  }

  return {
    enlist: () => seats.enlist(update),
    getOwner: () => seats.owner,
    subscribe(listener) {
      docListeners.add(listener);
      return () => {
        docListeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
  };
}

function fakeResult(
  block: CheckBlock,
  idx: number,
  isStale: boolean,
  snap: DevFakeStoreState,
  backend: "gpu" | "cpu",
): ParagraphCheckResult {
  const { blockId } = block;
  if (idx < 0) return { blockId, status: "too_short", findings: [], ignoredCount: 0 };
  if (isStale) return { blockId, status: "stale", findings: [], ignoredCount: 0 };
  const isCpuScan = snap.scanMode === "scanning" || snap.scanMode === "paused";
  if (isCpuScan && idx === 3) {
    return {
      blockId,
      status: snap.scanMode === "scanning" ? "scoring" : "queued",
      findings: [],
      ignoredCount: 0,
    };
  }
  if (isCpuScan && idx >= 4) return { blockId, status: "queued", findings: [], ignoredCount: 0 };

  const profile = snap.noFlags ? FIXED_PROFILES[0] : FIXED_PROFILES[idx % FIXED_PROFILES.length];
  const ignoredForBlock = snap.ignored.get(fakeTextHash(block.text));
  const findings = [];
  let ignoredCount = 0;
  if (profile.pAi >= 0.5) {
    const span = pickPhraseSpan(block.text, 0.28);
    const key = "span-0";
    if (span) {
      if (ignoredForBlock?.has(key)) {
        ignoredCount += 1;
      } else {
        findings.push({
          id: `${blockId}/${key}`,
          start: span.start,
          end: span.end,
          excerpt: block.text.slice(span.start, span.end),
          label: "May read as AI-written",
          strength: profile.score,
        });
      }
    }
  }
  return {
    blockId,
    status: "scored",
    meld: {
      modelVersion: "meld-v2-q4f16-r1",
      maxTokens: backend === "cpu" ? 256 : 512,
      truncated: backend === "cpu" && countWords(block.text) > 180,
      score: profile.score,
      pAi: profile.pAi,
      band: profile.band,
    },
    findings,
    ignoredCount,
  };
}
