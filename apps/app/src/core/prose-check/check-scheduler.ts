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
import { DocumentCheckSeats } from "./seats";
import type {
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
const FINDING_LABEL = "Elevated phrasing signal";

type Backend = "gpu" | "cpu";

type Prepared = { canonical: string; canonToRaw: number[]; textHash: string };

/** The scheduler's record of one eligible block in the owned view. */
/** Looked up, missed the cache and not being edited: only the worker can score it. */
function awaitsWorker(block: Block | undefined): block is Block {
  return Boolean(block?.prep && !block.stale && block.lookup === "done" && !block.score);
}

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

function projectFindings(
  blockId: string,
  rawText: string,
  prep: Prepared,
  pAi: number,
  score: CachedScoreEntry,
): FlaggedSpan[] {
  // Underlines only on paragraphs at 50%+ (design §7.2 item 4).
  if (pAi < 0.5) return [];
  const ignored = score.ignoredKeys?.length ? new Set(score.ignoredKeys) : null;
  const findings: FlaggedSpan[] = [];
  for (const hs of score.canonicalHotspots) {
    const key = findingKey(hs);
    if (ignored?.has(key)) continue;
    const [start, end] = mapCanonicalSpanToRaw(hs.start, hs.end, prep.canonToRaw, rawText);
    if (end <= start) continue;
    findings.push({
      id: findingId(blockId, key),
      start,
      end,
      excerpt: rawText.slice(start, end),
      label: FINDING_LABEL,
      strength: hs.avg,
    });
  }
  return findings;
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
export class DocumentCheckScheduler {
  private listeners = new Set<() => void>();
  private viewKey: string | null = null;
  private generation = 0;
  private blocks = new Map<string, Block>();
  private order: readonly string[] = [];
  private editedBlockId: string | null = null;
  private viewportStartBlockId: (() => string | null) | null = null;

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
    if (!block?.score) return;
    const key = keyOfFinding(blockId, id);
    const ignoredKeys = [...(block.score.ignoredKeys ?? []), key];
    block.score = { ...block.score, ignoredKeys };
    this.setResult(block);
    this.flush();
    void addIgnoredFindingKey(block.score.key, key);
  };

  private wire(): void {
    if (this.wired) return;
    this.wired = true;
    meldRuntime.subscribe(this.onRuntimeChange);
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => this.pump());
    }
    this.onRuntimeChange();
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
    this.order = [];
    this.editedBlockId = null;
    this.viewportStartBlockId = null;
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
      result: prior?.result ?? { blockId, status: "queued", findings: [] },
    };
    if (countProseWords(rawText) >= MELD_MODEL_SPEC.minProseWords) {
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
        buildScoreCacheKey(MELD_MODEL_SPEC.modelVersion, this.maxTokens, textHash)
      ) {
        // Back to text it was scored for (Undo): restore that score, no lookup.
        block.score = block.lastScore;
      } else {
        block.lookup = "pending";
        block.stale = prior !== undefined && blockId === this.editedBlockId;
      }
    }
    this.setResult(block);
    return block;
  }

  /** Batches IndexedDB reads for blocks not looked up yet; a full cache never loads the worker. */
  private lookUp(): void {
    const batch: Array<{ blockId: string; textHash: string; key: string }> = [];
    for (const block of this.blocks.values()) {
      if (block.lookup !== "pending" || block.stale || !block.prep) continue;
      block.lookup = "loading";
      const key = buildScoreCacheKey(
        MELD_MODEL_SPEC.modelVersion,
        this.maxTokens,
        block.prep.textHash,
      );
      batch.push({ blockId: block.blockId, textHash: block.prep.textHash, key });
    }
    if (batch.length === 0) return;
    const generation = this.generation;
    const maxTokens = this.maxTokens;
    this.lookupsInFlight++;
    void getCachedScores(batch.map((b) => b.key)).then((hits) => {
      this.lookupsInFlight--;
      if (generation !== this.generation || maxTokens !== this.maxTokens) {
        this.flush();
        return;
      }
      for (const { blockId, textHash, key } of batch) {
        const block = this.blocks.get(blockId);
        if (!block || block.prep?.textHash !== textHash || block.lookup !== "loading") continue;
        block.lookup = "done";
        block.score = hits.get(key) ?? null;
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
    // CPU scoring competes with typing for cores; GPU keeps going.
    if (this.typingHold && this.backend === "cpu") return;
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

    meldRuntime.scoreParagraph(next.prep.canonical).then(
      (scored) => {
        const entry: CachedScoreEntry = {
          key: buildScoreCacheKey(MELD_MODEL_SPEC.modelVersion, scored.maxTokens, job.textHash),
          score: scored.score,
          truncated: scored.truncated,
          canonicalHotspots: scored.canonicalHotspots,
          scoredAt: Date.now(),
        };
        // Cached by input even when the view moved on: Undo back to it is a free hit.
        void putCachedScore(entry);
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
      next = { blockId, status: "too_short", findings: [] };
    } else if (block.stale) {
      next = { blockId, status: "stale", findings: [] };
    } else if (score) {
      const pAi = scoreToProbability(score.score);
      next = {
        blockId,
        status: "scored",
        meld: {
          modelVersion: MELD_MODEL_SPEC.modelVersion,
          maxTokens: this.maxTokens,
          truncated: score.truncated,
          score: score.score,
          pAi,
          band: probabilityToBand(pAi),
        },
        findings: projectFindings(blockId, block.rawText, prep, pAi, score),
      };
    } else {
      const scoring = this.job?.blockId === blockId && this.job.textHash === prep.textHash;
      next = { blockId, status: scoring ? "scoring" : "queued", findings: [] };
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
    const base = { pause: this.pause, resume: this.resume, ignore: this.ignore };
    if (!this.seats.owner || !this.viewKey || !this.active || !this.backend) {
      return { ...base, status: { kind: "off" }, backend: null, results: new Map() };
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
    return { ...base, status, backend: this.backend, results };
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
