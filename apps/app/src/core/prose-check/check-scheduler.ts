import { countWords } from "@meridian/agent-edit/diff";
import type { ParagraphOrigin } from "@meridian/contracts/telemetry";
import { trackTelemetry } from "@/core/telemetry/telemetry-client";
import {
  addIgnoredFindingKeys,
  clearIgnoredFindingKeys,
  getIgnoredFindingKeys,
  IGNORE_CHANGE_STORAGE_KEY,
} from "./ignore-store";
import {
  type CanonicalHotspot,
  canonicalizeForMeld,
  mapCanonicalSpanToRaw,
  percentToBand,
  probabilityToPercent,
  scoreToProbability,
  sha256Hex,
} from "./meld-math";
import { meldRuntime } from "./meld-runtime";
import { MELD_MODEL_SPEC } from "./model-spec";
import {
  buildScoreCacheKey,
  type CachedScoreEntry,
  getCachedScores,
  putCachedScore,
} from "./score-cache";
import { DocumentCheckSeats } from "./seats";
import type {
  CheckBand,
  DocumentCheck,
  DocumentCheckInput,
  DocumentCheckSeat,
  FlaggedSpan,
  ParagraphCheckResult,
} from "./types";

const MOUNT_DELAY_MS = 2_000;
const TYPING_DEBOUNCE_MS = 2_500;
/** A released view keeps the worker this long, so switching documents doesn't reload it. */
const RELEASE_UNLOAD_MS = 2_000;
const FINDING_LABEL = "May read as AI-written";

type Backend = "gpu" | "cpu";

type Prepared = { canonical: string; canonToRaw: number[]; textHash: string };

/** Looked up, missed the cache and not being edited: only the worker can score it. */
function awaitsWorker(block: Block | undefined): block is Block {
  return Boolean(block?.prep && !block.stale && block.lookup === "done" && !block.score);
}

/** The scheduler's record of one eligible block in the owned view. */
type Block = {
  blockId: string;
  rawText: string;
  /** Null when the block is under the 40-word floor. */
  prep: Prepared | null;
  /** Edited and waiting for typing to pause; not looked up or scored until then. */
  stale: boolean;
  lookup: "pending" | "loading" | "done";
  /** Canonical score for `prep.textHash` at the current `maxTokens`; findings are projected on read. */
  score: CachedScoreEntry | null;
  /** The last score this paragraph had, kept through edits so Undo restores it at once. */
  lastScore: CachedScoreEntry | null;
  /** Prior score carried across an edit until a fresh worker rescore lands. */
  editedFrom: { score: number; band: CheckBand; wordCount: number } | null;
  result: ParagraphCheckResult;
};

type Job = { generation: number; blockId: string; textHash: string; maxTokens: number };

/** Canonical, so identical paragraphs share a cache entry and its ignored keys. */
function findingKey(hotspot: CanonicalHotspot): string {
  return `${hotspot.start}:${hotspot.end}`;
}

/** Finding ids are unique in the document: the underline, its popover anchor and Ignore all address one. */
function findingId(blockId: string, key: string): string {
  return `${blockId}/${key}`;
}

function keyOfFinding(blockId: string, id: string): string {
  return id.slice(blockId.length + 1);
}

/**
 * Interval overlap in canonical UTF-16 coordinates keeps an ignore intact when
 * the same paragraph is rescored under another `maxTokens` or `scoringVersion`
 * and a hotspot shifts by a few characters.
 */
function isSpanIgnored(
  hotspot: CanonicalHotspot,
  ignoredKeys: readonly string[] | undefined,
): boolean {
  if (!ignoredKeys?.length) return false;
  for (const key of ignoredKeys) {
    const colon = key.indexOf(":");
    if (colon <= 0) continue;
    const start = Number(key.slice(0, colon));
    const end = Number(key.slice(colon + 1));
    if (hotspot.start < end && start < hotspot.end) return true;
  }
  return false;
}

function projectFindings(
  blockId: string,
  rawText: string,
  prep: Prepared,
  band: CheckBand,
  score: CachedScoreEntry,
  ignoredKeys: readonly string[] | undefined,
): { findings: FlaggedSpan[]; ignoredCount: number } {
  // Underlines only on paragraphs at 50%+.
  if (band === "low") return { findings: [], ignoredCount: 0 };
  const findings: FlaggedSpan[] = [];
  let ignoredCount = 0;
  for (const hs of score.canonicalHotspots) {
    const key = findingKey(hs);
    const [start, end] = mapCanonicalSpanToRaw(hs.start, hs.end, prep.canonToRaw, rawText);
    if (end <= start) continue;
    if (isSpanIgnored(hs, ignoredKeys)) {
      ignoredCount++;
      continue;
    }
    findings.push({
      id: findingId(blockId, key),
      start,
      end,
      excerpt: rawText.slice(start, end),
      label: FINDING_LABEL,
      strength: hs.avg,
    });
  }
  return { findings, ignoredCount };
}

function sameStringList(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  const lenA = a?.length ?? 0;
  const lenB = b?.length ?? 0;
  if (lenA !== lenB) return false;
  for (let i = 0; i < lenA; i++) {
    if (a?.[i] !== b?.[i]) return false;
  }
  return true;
}

function isVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

/**
 * Scores the owning editor's document (see `seats.ts`), one paragraph at a time. The queue only
 * advances from `pump()`, which reads every condition that gates it; anything
 * that changes one of them calls `pump()`. A finishing job only writes its
 * result, so it can't decide whether the current view advances.
 */
class DocumentCheckScheduler {
  private listeners = new Set<() => void>();
  private viewKey: string | null = null;
  private generation = 0;
  private blocks = new Map<string, Block>();
  private ignoredByHash = new Map<string, readonly string[]>();
  private order: readonly string[] = [];
  private editedBlockId: string | null = null;
  private viewportStartBlockId: (() => string | null) | null = null;
  private originOf: ((blockId: string) => { origin: ParagraphOrigin; model?: string }) | null =
    null;

  private backend: Backend | null = null;
  private active = false;
  private paused = false;
  private mountHold = false;
  private typingHold = false;
  private job: Job | null = null;

  private mountTimer: ReturnType<typeof setTimeout> | null = null;
  private typingTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private wired = false;
  private dirty = false;
  private lookupsInFlight = 0;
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

  getSnapshot = (): DocumentCheck => this.snapshot;

  private seats = new DocumentCheckSeats(() => this.onOwnerChange());

  enlist(): DocumentCheckSeat {
    this.wire();
    return this.seats.enlist((input) => this.update(input));
  }

  getOwner = (): DocumentCheckSeat | null => this.seats.owner;

  /** A new owner starts from its own document, the way a document switch does. */
  private onOwnerChange(): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    this.resetView();
    this.flush();
    this.pump();
    if (this.seats.owner) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      if (!this.seats.owner) meldRuntime.unloadWorker();
    }, RELEASE_UNLOAD_MS);
  }

  pause = (): void => {
    if (this.paused) return;
    this.paused = true;
    this.dirty = true;
    this.flush();
  };

  resume = (): void => {
    if (!this.paused) return;
    this.paused = false;
    this.dirty = true;
    this.flush();
    this.pump();
  };

  ignore = (blockId: string, id: string): void => {
    const block = this.blocks.get(blockId);
    if (!block?.prep) return;
    const band = block.result.meld?.band;
    const originInfo = this.originOf?.(blockId);
    this.applyIgnoredKeys(new Map([[block.prep.textHash, [keyOfFinding(blockId, id)]]]));
    trackTelemetry({
      event: "meld_action",
      properties: {
        action: "ignore",
        ...(band ? { band } : {}),
        ...(originInfo ? { origin: originInfo.origin } : {}),
        ...(originInfo?.model ? { originModel: originInfo.model } : {}),
      },
    });
  };

  ignoreAll = (blockIds: readonly string[]): void => {
    const grouped = new Map<string, Set<string>>();
    const ignoredBlocks: Block[] = [];
    for (const blockId of blockIds) {
      const block = this.blocks.get(blockId);
      if (!block?.prep || block.result.findings.length === 0) continue;
      ignoredBlocks.push(block);
      let keys = grouped.get(block.prep.textHash);
      if (!keys) {
        keys = new Set();
        grouped.set(block.prep.textHash, keys);
      }
      for (const finding of block.result.findings) {
        keys.add(keyOfFinding(blockId, finding.id));
      }
    }
    if (grouped.size === 0) return;
    const updates = new Map<string, readonly string[]>();
    for (const [textHash, keys] of grouped) updates.set(textHash, [...keys]);
    this.applyIgnoredKeys(updates);
    const single = ignoredBlocks.length === 1 ? ignoredBlocks[0] : undefined;
    const singleOrigin = single ? this.originOf?.(single.blockId) : undefined;
    trackTelemetry({
      event: "meld_action",
      properties: {
        action: "ignore_all",
        count: ignoredBlocks.length,
        ...(single?.result.meld?.band ? { band: single.result.meld.band } : {}),
        ...(singleOrigin ? { origin: singleOrigin.origin } : {}),
        ...(singleOrigin?.model ? { originModel: singleOrigin.model } : {}),
      },
    });
  };

  restoreAll = (): void => {
    const hashes = new Set<string>();
    let restoredCount = 0;
    for (const block of this.blocks.values()) {
      const hash = block.prep?.textHash;
      if (hash && this.ignoredByHash.has(hash)) {
        hashes.add(hash);
        restoredCount++;
      }
    }
    if (hashes.size === 0) return;
    for (const hash of hashes) this.ignoredByHash.delete(hash);
    for (const block of this.blocks.values()) {
      if (block.prep && hashes.has(block.prep.textHash)) {
        this.setResult(block);
      }
    }
    this.flush();
    void clearIgnoredFindingKeys([...hashes]);
    trackTelemetry({
      event: "meld_action",
      properties: {
        action: "restore_all",
        count: restoredCount,
      },
    });
  };

  private applyIgnoredKeys(updates: ReadonlyMap<string, readonly string[]>): void {
    if (updates.size === 0) return;
    const changed = new Set<string>();
    for (const [textHash, added] of updates) {
      const next = new Set(this.ignoredByHash.get(textHash) ?? []);
      const before = next.size;
      for (const key of added) next.add(key);
      if (next.size === before) continue;
      this.ignoredByHash.set(textHash, [...next]);
      changed.add(textHash);
    }
    if (changed.size === 0) return;
    for (const block of this.blocks.values()) {
      if (block.prep && changed.has(block.prep.textHash)) {
        this.setResult(block);
      }
    }
    this.flush();
    void addIgnoredFindingKeys(updates);
  }

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    meldRuntime.subscribe(this.onRuntimeChange);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => this.pump());
    }
    if (typeof window !== "undefined") {
      window.addEventListener("storage", this.onStorage);
    }
    this.onRuntimeChange();
  }

  private onStorage = (event: StorageEvent): void => {
    if (event.key !== IGNORE_CHANGE_STORAGE_KEY) return;
    void this.syncIgnoresFromStore();
  };

  private async syncIgnoresFromStore(): Promise<void> {
    const hashes = new Set<string>();
    for (const block of this.blocks.values()) {
      if (block.prep) hashes.add(block.prep.textHash);
    }
    if (hashes.size === 0) return;
    const generation = this.generation;
    const fresh = await getIgnoredFindingKeys([...hashes]);
    if (generation !== this.generation) return;
    const changed = new Set<string>();
    for (const hash of hashes) {
      const next = fresh.get(hash);
      const prev = this.ignoredByHash.get(hash);
      if (sameStringList(prev, next)) continue;
      if (next?.length) this.ignoredByHash.set(hash, next);
      else this.ignoredByHash.delete(hash);
      changed.add(hash);
    }
    if (changed.size === 0) return;
    for (const block of this.blocks.values()) {
      if (block.prep && changed.has(block.prep.textHash)) {
        this.setResult(block);
      }
    }
    this.flush();
  }

  private onRuntimeChange = (): void => {
    const d = meldRuntime.getSnapshot();
    const active = d?.kind === "installed" && d.enabled && d.runtime !== "unavailable";
    const backend = d?.kind === "installed" ? d.backend : null;
    if (active !== this.active) this.dirty = true;
    this.active = active;
    if (backend !== this.backend) {
      this.backend = backend;
      this.dirty = true;
      // GPU and CPU truncate differently, so their scores live under different keys.
      for (const block of this.blocks.values()) {
        if (!block.prep) continue;
        block.score = null;
        block.lookup = "pending";
        this.setResult(block);
      }
      this.lookUp();
    }
    this.flush();
    this.pump();
  };

  private get maxTokens(): number {
    return this.backend === "cpu" ? MELD_MODEL_SPEC.maxTokensCpu : MELD_MODEL_SPEC.maxTokensGpu;
  }

  private resetView(): void {
    this.generation++;
    this.viewKey = null;
    this.blocks.clear();
    this.ignoredByHash.clear();
    this.order = [];
    this.editedBlockId = null;
    this.viewportStartBlockId = null;
    this.originOf = null;
    this.mountHold = false;
    this.typingHold = false;
    if (this.mountTimer) clearTimeout(this.mountTimer);
    if (this.typingTimer) clearTimeout(this.typingTimer);
    this.mountTimer = null;
    this.typingTimer = null;
    this.dirty = true;
  }

  private update(input: DocumentCheckInput): void {
    if (input.viewKey !== this.viewKey) {
      this.resetView();
      this.viewKey = input.viewKey;
      this.mountHold = true;
      this.mountTimer = setTimeout(() => {
        this.mountTimer = null;
        this.mountHold = false;
        this.pump();
      }, MOUNT_DELAY_MS);
    }
    this.editedBlockId = input.editedBlockId;
    this.viewportStartBlockId = input.viewportStartBlockId ?? null;
    this.originOf = input.originOf ?? null;

    let edited = false;
    for (const { blockId, text } of input.blocks) {
      const prior = this.blocks.get(blockId);
      // Unchanged blocks keep their text string, so this is a pointer compare.
      if (prior?.rawText === text) continue;
      const block = this.prepare(blockId, text, prior);
      this.blocks.set(blockId, block);
      if (!prior) this.dirty = true;
      if (block.stale) edited = true;
    }
    if (this.order.length !== input.blocks.length || this.blocks.size !== input.blocks.length) {
      const live = new Set<string>();
      for (const { blockId } of input.blocks) live.add(blockId);
      for (const id of this.blocks.keys()) {
        if (!live.has(id)) {
          this.blocks.delete(id);
          this.dirty = true;
        }
      }
    }
    this.order = input.blocks.map((b) => b.blockId);

    if (edited) {
      this.typingHold = true;
      if (this.typingTimer) clearTimeout(this.typingTimer);
      this.typingTimer = setTimeout(this.endTypingHold, TYPING_DEBOUNCE_MS);
    }
    this.lookUp();
    this.flush();
    this.pump();
  }

  private endTypingHold = (): void => {
    this.typingTimer = null;
    this.typingHold = false;
    for (const block of this.blocks.values()) {
      if (!block.stale) continue;
      block.stale = false;
      this.setResult(block);
    }
    this.lookUp();
    this.flush();
    this.pump();
  };

  private prepare(blockId: string, rawText: string, prior: Block | undefined): Block {
    const block: Block = {
      blockId,
      rawText,
      prep: null,
      stale: false,
      lookup: "done",
      score: null,
      lastScore: prior?.score ?? prior?.lastScore ?? null,
      editedFrom: prior?.editedFrom ?? null,
      result: prior?.result ?? { blockId, status: "queued", findings: [], ignoredCount: 0 },
    };
    if (countWords(rawText) >= MELD_MODEL_SPEC.minProseWords) {
      const { canonical, canonToRaw } = canonicalizeForMeld(rawText);
      const textHash = sha256Hex(canonical);
      block.prep = { canonical, canonToRaw, textHash };
      if (prior?.prep?.textHash === textHash) {
        // Same canonical text (e.g. whitespace edits): keep the score, re-project its spans.
        block.score = prior.score;
        block.lookup = prior.lookup;
        block.stale = prior.stale;
      } else if (
        block.lastScore?.key ===
        buildScoreCacheKey(
          MELD_MODEL_SPEC.modelVersion,
          MELD_MODEL_SPEC.scoringVersion,
          this.maxTokens,
          textHash,
        )
      ) {
        // Back to text it was scored for (Undo): restore that score, no lookup.
        block.score = block.lastScore;
        block.editedFrom = null;
      } else {
        if (prior?.score) {
          const prevBand = percentToBand(
            probabilityToPercent(scoreToProbability(prior.score.score)),
          );
          block.editedFrom = {
            score: prior.score.score,
            band: prevBand,
            wordCount: countWords(prior.rawText),
          };
        }
        block.lookup = "pending";
        block.stale = prior !== undefined && blockId === this.editedBlockId;
      }
    } else {
      block.editedFrom = null;
    }
    this.setResult(block);
    return block;
  }

  /** Batches IndexedDB reads for blocks not looked up yet; a full cache never loads the worker. */
  private lookUp(): void {
    // Cache keys depend on the backend's token limit; a backend arriving re-queues every block.
    if (!this.backend) return;
    const batch: Array<{ blockId: string; textHash: string; key: string }> = [];
    for (const block of this.blocks.values()) {
      if (block.lookup !== "pending" || block.stale || !block.prep) continue;
      block.lookup = "loading";
      const key = buildScoreCacheKey(
        MELD_MODEL_SPEC.modelVersion,
        MELD_MODEL_SPEC.scoringVersion,
        this.maxTokens,
        block.prep.textHash,
      );
      batch.push({ blockId: block.blockId, textHash: block.prep.textHash, key });
    }
    if (batch.length === 0) return;
    const generation = this.generation;
    const maxTokens = this.maxTokens;
    this.lookupsInFlight++;
    void Promise.all([
      meldRuntime.isFake()
        ? Promise.resolve(new Map<string, CachedScoreEntry>())
        : getCachedScores(batch.map((b) => b.key)),
      getIgnoredFindingKeys(batch.map((b) => b.textHash)),
    ]).then(([hits, ignores]) => {
      this.lookupsInFlight--;
      if (generation !== this.generation || maxTokens !== this.maxTokens) {
        this.flush();
        return;
      }
      for (const { blockId, textHash, key } of batch) {
        const ignoredKeys = ignores.get(textHash);
        if (ignoredKeys?.length) this.ignoredByHash.set(textHash, ignoredKeys);
        else this.ignoredByHash.delete(textHash);
        const block = this.blocks.get(blockId);
        if (!block || block.prep?.textHash !== textHash || block.lookup !== "loading") continue;
        block.lookup = "done";
        block.score = hits.get(key) ?? null;
        if (block.score) block.editedFrom = null;
        this.setResult(block);
      }
      this.flush();
      this.pump();
    });
  }

  /** The one place the queue advances. */
  private pump(): void {
    if (this.job || !this.seats.owner || !this.viewKey || !this.active || !this.backend) return;
    if (this.paused || this.mountHold || !isVisible()) return;
    // Either tier competes with typing: CPU for cores, GPU for the page's frames.
    if (this.typingHold) return;
    const next = this.nextBlock();
    if (!next?.prep) return;

    const job: Job = {
      generation: this.generation,
      blockId: next.blockId,
      textHash: next.prep.textHash,
      maxTokens: this.maxTokens,
    };
    this.job = job;
    this.setResult(next);
    this.flush();

    const wordCount = countWords(next.rawText);
    meldRuntime.scoreParagraph(next.prep.canonical).then(
      (scored) => {
        const entry: CachedScoreEntry = {
          key: buildScoreCacheKey(
            MELD_MODEL_SPEC.modelVersion,
            MELD_MODEL_SPEC.scoringVersion,
            scored.maxTokens,
            job.textHash,
          ),
          score: scored.score,
          truncated: scored.truncated,
          canonicalHotspots: scored.canonicalHotspots,
          scoredAt: Date.now(),
        };
        // Cached by input even when the view moved on: Undo back to it is a free hit.
        // Fake scores stay in memory so turning the fake off never serves them as real.
        if (!scored.fake) {
          void putCachedScore(entry);
          const pAi = scoreToProbability(scored.score);
          const percent = probabilityToPercent(pAi);
          const band = percentToBand(percent);
          const originInfo = this.originOf?.(job.blockId) ?? { origin: "unknown" as const };
          trackTelemetry({
            event: "meld_paragraph_scored",
            properties: {
              score: scored.score,
              percent,
              band,
              wordCount,
              truncated: scored.truncated,
              backend: scored.backend,
              modelVersion: MELD_MODEL_SPEC.modelVersion,
              scoringVersion: MELD_MODEL_SPEC.scoringVersion,
              origin: originInfo.origin,
              ...(originInfo.model ? { originModel: originInfo.model } : {}),
            },
          });
          const liveBlock = this.blocks.get(job.blockId);
          if (
            job.generation === this.generation &&
            liveBlock?.prep?.textHash === job.textHash &&
            liveBlock.editedFrom
          ) {
            const prev = liveBlock.editedFrom;
            liveBlock.editedFrom = null;
            trackTelemetry({
              event: "meld_edited_then_rescored",
              properties: {
                prevScore: prev.score,
                prevBand: prev.band,
                newScore: scored.score,
                newBand: band,
                wordCountDelta: wordCount - prev.wordCount,
                backend: scored.backend,
                modelVersion: MELD_MODEL_SPEC.modelVersion,
                origin: originInfo.origin,
                ...(originInfo.model ? { originModel: originInfo.model } : {}),
              },
            });
          }
        }
        this.finish(job, entry);
      },
      () => this.finish(job, null),
    );
  }

  private finish(job: Job, entry: CachedScoreEntry | null): void {
    this.job = null;
    const block = this.blocks.get(job.blockId);
    if (job.generation === this.generation && block) {
      if (
        entry &&
        block.prep?.textHash === job.textHash &&
        job.maxTokens === this.maxTokens &&
        !block.score
      ) {
        block.score = entry;
      }
      this.setResult(block);
    }
    this.flush();
    this.pump();
  }

  private nextBlock(): Block | null {
    const ready = awaitsWorker;
    const edited = this.editedBlockId ? this.blocks.get(this.editedBlockId) : undefined;
    if (ready(edited)) return edited;

    // Skip the viewport DOM read when zero or one block is ready (e.g. typing in a scored doc).
    let firstReady: Block | null = null;
    let readyCount = 0;
    for (const id of this.order) {
      const block = this.blocks.get(id);
      if (!ready(block)) continue;
      firstReady ??= block;
      readyCount++;
      if (readyCount > 1) break;
    }
    if (readyCount <= 1) return firstReady;

    const anchorId = this.viewportStartBlockId?.() ?? null;
    const startIndex = anchorId ? this.order.indexOf(anchorId) : -1;
    if (startIndex > 0) {
      for (let i = startIndex; i < this.order.length; i++) {
        const block = this.blocks.get(this.order[i]!);
        if (ready(block)) return block;
      }
    }
    return firstReady;
  }

  /** Replaces a block's result only when something the writer sees changed. */
  private setResult(block: Block): void {
    const prev = block.result;
    const { blockId, prep, score } = block;
    let next: ParagraphCheckResult;
    if (!prep) {
      next = { blockId, status: "too_short", findings: [], ignoredCount: 0 };
    } else if (block.stale) {
      next = { blockId, status: "stale", findings: [], ignoredCount: 0 };
    } else if (score) {
      const pAi = scoreToProbability(score.score);
      const percent = probabilityToPercent(pAi);
      const band = percentToBand(percent);
      const { findings, ignoredCount } = projectFindings(
        blockId,
        block.rawText,
        prep,
        band,
        score,
        this.ignoredByHash.get(prep.textHash),
      );
      next = {
        blockId,
        status: "scored",
        meld: {
          modelVersion: MELD_MODEL_SPEC.modelVersion,
          maxTokens: this.maxTokens,
          truncated: score.truncated,
          score: score.score,
          pAi,
          percent,
          band,
        },
        findings,
        ignoredCount,
      };
    } else {
      const scoring = this.job?.blockId === blockId && this.job.textHash === prep.textHash;
      next = { blockId, status: scoring ? "scoring" : "queued", findings: [], ignoredCount: 0 };
    }
    if (next.status === prev.status && next.status !== "scored") return;
    if (next.status === "scored" && prev.status === "scored" && sameScored(prev, next)) return;
    block.result = next;
    this.dirty = true;
  }

  private flush(): void {
    // A lookup takes milliseconds; publishing before it lands would flash
    // "No flags" over a fully cached chapter.
    if (!this.dirty || this.lookupsInFlight > 0) return;
    this.dirty = false;
    this.snapshot = this.computeSnapshot();
    for (const listener of this.listeners) listener();
  }

  private computeSnapshot(): DocumentCheck {
    const base = {
      pause: this.pause,
      resume: this.resume,
      ignore: this.ignore,
      ignoreAll: this.ignoreAll,
      restoreAll: this.restoreAll,
    };
    if (!this.seats.owner || !this.viewKey || !this.active || !this.backend) {
      return { ...base, status: { kind: "off" }, results: new Map() };
    }
    const results = new Map<string, ParagraphCheckResult>();
    // Progress counts only paragraphs waiting on the worker: a cache lookup or
    // a paragraph being edited is not scoring, and shouldn't read as a scan.
    let total = 0;
    let waiting = 0;
    for (const id of this.order) {
      const block = this.blocks.get(id);
      if (!block) continue;
      results.set(id, block.result);
      if (!block.prep) continue;
      total++;
      if (awaitsWorker(block)) waiting++;
    }
    const done = total - waiting;
    const status: DocumentCheck["status"] =
      waiting === 0
        ? { kind: "done" }
        : this.paused
          ? { kind: "paused", done, total }
          : { kind: "scanning", done, total };
    return { ...base, status, results };
  }
}

function sameScored(a: ParagraphCheckResult, b: ParagraphCheckResult): boolean {
  if (
    a.meld?.score !== b.meld?.score ||
    a.meld?.maxTokens !== b.meld?.maxTokens ||
    a.meld?.truncated !== b.meld?.truncated
  ) {
    return false;
  }
  if (a.ignoredCount !== b.ignoredCount) return false;
  if (a.findings.length !== b.findings.length) return false;
  return a.findings.every((f, i) => {
    const g = b.findings[i];
    return (
      g !== undefined &&
      f.id === g.id &&
      f.start === g.start &&
      f.end === g.end &&
      f.excerpt === g.excerpt &&
      f.label === g.label &&
      f.strength === g.strength
    );
  });
}

export const documentCheckScheduler = new DocumentCheckScheduler();
