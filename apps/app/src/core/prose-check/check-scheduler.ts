import {
  type CanonicalHotspot,
  canonicalizeForMeld,
  countProseWords,
  mapCanonicalSpanToRaw,
  probabilityToBand,
  scoreToProbability,
  sha256Hex,
} from "./meld-math";
import { meldRuntime } from "./meld-runtime";
import { MELD_MODEL_SPEC } from "./model-spec";
import {
  addIgnoredFindingKey,
  buildScoreCacheKey,
  type CachedScoreEntry,
  getCachedScores,
  putCachedScore,
} from "./score-cache";
import type { DocumentCheck, DocumentCheckInput, FlaggedSpan, ParagraphCheckResult } from "./types";

const MOUNT_DELAY_MS = 2_000;
const TYPING_DEBOUNCE_MS = 2_500;
const FINDING_LABEL = "Elevated phrasing signal";

type PreparedBlock = {
  blockId: string;
  rawText: string;
  wordCount: number;
  canonical: string;
  canonToRaw: number[];
  textHash: string;
  cacheKey: string;
};

function findingKey(hotspot: CanonicalHotspot): string {
  return `${hotspot.start}:${hotspot.end}`;
}

function buildFindings(
  block: PreparedBlock,
  pAi: number,
  canonicalHotspots: readonly CanonicalHotspot[],
  ignoredKeys?: readonly string[],
): FlaggedSpan[] {
  // Show wavy underlines only when pAi >= 0.50 (design §7.2 item 4).
  if (pAi < 0.5) return [];
  const ignored = ignoredKeys?.length ? new Set(ignoredKeys) : null;
  const findings: FlaggedSpan[] = [];
  for (const hs of canonicalHotspots) {
    const id = findingKey(hs);
    if (ignored?.has(id)) continue;
    const [start, end] = mapCanonicalSpanToRaw(
      hs.start,
      hs.end,
      block.canonToRaw,
      block.rawText.length,
    );
    if (end <= start) continue;
    findings.push({
      id,
      start,
      end,
      excerpt: block.rawText.slice(start, end),
      label: FINDING_LABEL,
      strength: hs.avg,
    });
  }
  return findings;
}

function buildScoredResult(
  block: PreparedBlock,
  maxTokens: number,
  entry: {
    score: number;
    truncated: boolean;
    canonicalHotspots: readonly CanonicalHotspot[];
    ignoredKeys?: readonly string[];
  },
): ParagraphCheckResult {
  const pAi = scoreToProbability(entry.score);
  return {
    blockId: block.blockId,
    textHash: block.textHash,
    wordCount: block.wordCount,
    status: "scored",
    meld: {
      modelVersion: MELD_MODEL_SPEC.modelVersion,
      maxTokens,
      truncated: entry.truncated,
      score: entry.score,
      pAi,
      band: probabilityToBand(pAi),
    },
    findings: buildFindings(block, pAi, entry.canonicalHotspots, entry.ignoredKeys),
  };
}

export class DocumentCheckScheduler {
  private listeners = new Set<() => void>();
  private viewKey: string | null = null;
  private backend: "gpu" | "cpu" | null = null;
  private maxTokens: number = MELD_MODEL_SPEC.maxTokensGpu;
  private active = false;
  private paused = false;

  private preparedById = new Map<string, PreparedBlock>();
  private blockOrder: string[] = [];
  private visibleIds: readonly string[] = [];
  private editedBlockId: string | null = null;
  private lastEditedHash = new Map<string, string>();

  private results = new Map<string, ParagraphCheckResult>();
  private pendingQueue: string[] = [];
  private scoringBlockId: string | null = null;
  private isTypingHold = false;

  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private snapshot: DocumentCheck;

  constructor() {
    this.snapshot = this.computeSnapshot();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DocumentCheck => {
    return this.snapshot;
  };

  private emit(): void {
    this.snapshot = this.computeSnapshot();
    for (const listener of this.listeners) listener();
  }

  private computeSnapshot(): DocumentCheck {
    if (!this.active || !this.viewKey || !this.backend) {
      return {
        status: { kind: "off" },
        backend: null,
        results: new Map(),
        pause: this.pause,
        resume: this.resume,
        ignore: this.ignore,
      };
    }

    let total = 0;
    let done = 0;
    for (const id of this.blockOrder) {
      const res = this.results.get(id);
      if (!res || res.status === "too_short") continue;
      total++;
      if (res.status === "scored") done++;
    }

    let status: DocumentCheck["status"];
    if (total === 0 || done >= total) {
      status = { kind: "done" };
    } else if (this.paused) {
      status = { kind: "paused", done, total };
    } else {
      status = { kind: "scanning", done, total };
    }

    return {
      status,
      backend: this.backend,
      results: new Map(this.results),
      pause: this.pause,
      resume: this.resume,
      ignore: this.ignore,
    };
  }

  pause = (): void => {
    if (this.paused) return;
    this.paused = true;
    this.clearTimers();
    this.emit();
  };

  resume = (): void => {
    if (!this.paused) return;
    this.paused = false;
    this.emit();
    this.scheduleDrain(0);
  };

  ignore = (blockId: string, findingId: string): void => {
    const existing = this.results.get(blockId);
    const prepared = this.preparedById.get(blockId);
    if (!existing || !prepared) return;
    const filtered = existing.findings.filter((f) => f.id !== findingId);
    if (filtered.length === existing.findings.length) return;
    this.results.set(blockId, { ...existing, findings: filtered });
    this.emit();
    void addIgnoredFindingKey(prepared.cacheKey, findingId);
  };

  private clearTimers(): void {
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  update(
    input: DocumentCheckInput,
    detectorBackend: "gpu" | "cpu" | null,
    detectorActive: boolean,
  ): void {
    const shouldBeActive = Boolean(detectorActive && detectorBackend && input.viewKey);

    if (!shouldBeActive) {
      const wasActive = this.active || this.viewKey !== null;
      this.active = false;
      this.viewKey = null;
      this.backend = null;
      this.pendingQueue = [];
      this.preparedById.clear();
      this.blockOrder = [];
      this.results.clear();
      this.clearTimers();
      this.generation++;
      if (input.viewKey === null) {
        meldRuntime.notifyNoActiveView();
      }
      if (wasActive) this.emit();
      return;
    }

    const viewChanged =
      !this.active || this.viewKey !== input.viewKey || this.backend !== detectorBackend;

    this.active = true;
    this.viewKey = input.viewKey;
    this.backend = detectorBackend;
    this.maxTokens =
      detectorBackend === "gpu" ? MELD_MODEL_SPEC.maxTokensGpu : MELD_MODEL_SPEC.maxTokensCpu;
    this.visibleIds = input.visibleBlockIds;
    this.editedBlockId = input.editedBlockId;

    if (viewChanged) {
      this.generation++;
      this.clearTimers();
      this.pendingQueue = [];
      this.results.clear();
      this.preparedById.clear();
      this.lastEditedHash.clear();
      this.isTypingHold = false;
    }

    const gen = this.generation;
    const nextOrder: string[] = [];
    const nextPrepared = new Map<string, PreparedBlock>();
    const uncachedBlocks: PreparedBlock[] = [];
    let editedChanged = false;

    for (const block of input.blocks) {
      nextOrder.push(block.blockId);
      const wordCount = countProseWords(block.text);

      if (wordCount < MELD_MODEL_SPEC.minProseWords) {
        this.results.set(block.blockId, {
          blockId: block.blockId,
          textHash: "",
          wordCount,
          status: "too_short",
          findings: [],
        });
        continue;
      }

      const prevPrepared = this.preparedById.get(block.blockId);
      let prepared: PreparedBlock;
      if (prevPrepared && prevPrepared.rawText === block.text) {
        prepared = prevPrepared;
      } else {
        const { canonical, canonToRaw } = canonicalizeForMeld(block.text);
        const textHash = sha256Hex(canonical);
        const cacheKey = buildScoreCacheKey(MELD_MODEL_SPEC.modelVersion, this.maxTokens, textHash);
        prepared = {
          blockId: block.blockId,
          rawText: block.text,
          wordCount,
          canonical,
          canonToRaw,
          textHash,
          cacheKey,
        };
      }
      nextPrepared.set(block.blockId, prepared);

      const existing = this.results.get(block.blockId);
      if (existing && existing.status === "scored" && existing.textHash === prepared.textHash) {
        continue;
      }

      // If this is the block the writer is actively editing and its text changed,
      // clear stale underlines immediately and mark it stale pending 2.5s debounce.
      const prevHash = this.lastEditedHash.get(block.blockId);
      if (
        input.editedBlockId === block.blockId &&
        prevHash !== undefined &&
        prevHash !== prepared.textHash
      ) {
        editedChanged = true;
        this.results.set(block.blockId, {
          blockId: block.blockId,
          textHash: prepared.textHash,
          wordCount: prepared.wordCount,
          status: "stale",
          findings: [],
        });
      } else if (!existing || existing.textHash !== prepared.textHash) {
        this.results.set(block.blockId, {
          blockId: block.blockId,
          textHash: prepared.textHash,
          wordCount: prepared.wordCount,
          status: "queued",
          findings: [],
        });
      }
      this.lastEditedHash.set(block.blockId, prepared.textHash);
      uncachedBlocks.push(prepared);
    }

    // Drop results for blocks removed from the document.
    const liveIds = new Set(nextOrder);
    for (const id of [...this.results.keys()]) {
      if (!liveIds.has(id)) this.results.delete(id);
    }

    this.blockOrder = nextOrder;
    this.preparedById = nextPrepared;

    if (editedChanged) {
      this.isTypingHold = true;
      if (this.debounceTimer) clearTimeout(this.debounceTimer);
      this.debounceTimer = setTimeout(() => {
        this.debounceTimer = null;
        this.isTypingHold = false;
        this.scheduleDrain(0);
      }, TYPING_DEBOUNCE_MS);
    }

    if (uncachedBlocks.length === 0) {
      this.pendingQueue = [];
      this.emit();
      return;
    }

    // Batch IndexedDB lookup first (< 15 ms); if all hit cache, worker never loads.
    const keys = uncachedBlocks.map((b) => b.cacheKey);
    void getCachedScores(keys).then((hits) => {
      if (gen !== this.generation || !this.active) return;

      const stillUncached: string[] = [];
      for (const block of uncachedBlocks) {
        const current = this.preparedById.get(block.blockId);
        if (!current || current.textHash !== block.textHash) continue;
        const hit = hits.get(block.cacheKey);
        if (hit) {
          this.results.set(block.blockId, buildScoredResult(current, this.maxTokens, hit));
        } else {
          stillUncached.push(block.blockId);
        }
      }

      this.pendingQueue = this.orderQueue(stillUncached);
      this.emit();

      if (this.pendingQueue.length === 0 || this.paused) return;

      if (viewChanged) {
        this.scheduleDrain(MOUNT_DELAY_MS);
      } else if (!this.isTypingHold) {
        this.scheduleDrain(0);
      }
    });
  }

  private orderQueue(blockIds: readonly string[]): string[] {
    const idSet = new Set(blockIds);
    const ordered: string[] = [];

    if (this.editedBlockId && idSet.has(this.editedBlockId)) {
      ordered.push(this.editedBlockId);
      idSet.delete(this.editedBlockId);
    }
    for (const visId of this.visibleIds) {
      if (idSet.has(visId)) {
        ordered.push(visId);
        idSet.delete(visId);
      }
    }
    for (const id of this.blockOrder) {
      if (idSet.has(id)) {
        ordered.push(id);
        idSet.delete(id);
      }
    }
    return ordered;
  }

  private scheduleDrain(delayMs: number): void {
    if (this.paused || !this.active || this.scoringBlockId) return;
    if (this.pendingQueue.length === 0) return;

    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      void this.drainNext();
    }, delayMs);
  }

  private async drainNext(): Promise<void> {
    if (this.paused || !this.active || this.scoringBlockId) return;
    if (this.isTypingHold && this.backend === "cpu") return;
    if (typeof document !== "undefined" && document.visibilityState !== "visible") return;

    const nextId = this.pendingQueue.shift();
    if (!nextId) return;

    const block = this.preparedById.get(nextId);
    if (!block) {
      void this.drainNext();
      return;
    }

    const existing = this.results.get(nextId);
    if (existing?.status === "scored" && existing.textHash === block.textHash) {
      void this.drainNext();
      return;
    }

    const gen = this.generation;
    const expectedHash = block.textHash;
    this.scoringBlockId = nextId;
    this.results.set(nextId, {
      blockId: nextId,
      textHash: expectedHash,
      wordCount: block.wordCount,
      status: "scoring",
      findings: [],
    });
    this.emit();

    try {
      const scored = await meldRuntime.scoreParagraph(block.canonical);
      const cacheKey = buildScoreCacheKey(
        MELD_MODEL_SPEC.modelVersion,
        scored.maxTokens,
        expectedHash,
      );
      const cacheEntry: CachedScoreEntry = {
        key: cacheKey,
        score: scored.score,
        truncated: scored.truncated,
        canonicalHotspots: scored.canonicalHotspots,
        scoredAt: Date.now(),
      };
      // Always cache by input hash (even if view or text changed while in flight: free Undo hit).
      void putCachedScore(cacheEntry);

      this.scoringBlockId = null;

      // Apply to UI only if the view and block hash still match.
      if (gen === this.generation && this.active) {
        const latest = this.preparedById.get(nextId);
        if (latest && latest.textHash === expectedHash) {
          this.results.set(nextId, buildScoredResult(latest, scored.maxTokens, cacheEntry));
        }
        this.emit();
        if (this.pendingQueue.length > 0 && !this.paused && !this.isTypingHold) {
          void this.drainNext();
        }
      }
    } catch {
      this.scoringBlockId = null;
      if (gen === this.generation && this.active) {
        const latest = this.preparedById.get(nextId);
        if (latest && latest.textHash === expectedHash) {
          this.results.set(nextId, {
            blockId: nextId,
            textHash: expectedHash,
            wordCount: latest.wordCount,
            status: "queued",
            findings: [],
          });
        }
        this.emit();
      }
    }
  }
}

export const documentCheckScheduler = new DocumentCheckScheduler();
