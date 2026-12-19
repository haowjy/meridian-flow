import type { ParagraphOrigin } from "@meridian/contracts/telemetry";

export type CheckBand = "low" | "moderate" | "high"; // <50% | 50-79% | 80%+

export type FlaggedSpan = {
  /** Unique in the document. */
  id: string;
  /** UTF-16 character offsets in the block's extracted plain text (mapped to PM positions). */
  start: number;
  end: number;
  excerpt: string;
  /** Short title shown in popover ("May read as AI-written"). */
  label: string;
  /** Per-span mean c_tok logit. */
  strength: number;
};

export type ParagraphCheckResult = {
  blockId: string;
  status: "too_short" | "queued" | "scoring" | "scored" | "stale";
  meld?: {
    modelVersion: string;
    maxTokens: number;
    truncated: boolean;
    score: number; // raw MELD logit
    /**
     * `sigmoid(score)`, upstream's `p_ai`. MELD's separate 1%-false-positive
     * `flagged` threshold is not applied here.
     */
    pAi: number;
    /** Rounded whole percent (`0–100`) shown in badges; `band` derives from this. */
    percent: number;
    band: CheckBand;
  };
  findings: readonly FlaggedSpan[];
  /** Number of findings on this paragraph that the writer ignored. */
  ignoredCount: number;
};

export type FlaggedParagraphResult = ParagraphCheckResult & {
  status: "scored";
  meld: NonNullable<ParagraphCheckResult["meld"]>;
};

/**
 * The one definition of "flagged": a scored paragraph with at least one
 * unignored finding. The bubble, pill, Ask AI and editor marks all read this.
 */
export function isParagraphFlagged(
  result: ParagraphCheckResult | undefined,
): result is FlaggedParagraphResult {
  return result?.status === "scored" && result.meld !== undefined && result.findings.length > 0;
}

export type DetectorState =
  | {
      kind: "unsupported";
      reason: "mobile" | "low_memory" | "no_fast_compute" | "language";
      cached: boolean;
    }
  | { kind: "not_downloaded"; backend: "gpu" | "cpu"; lastError?: "storage" | "network" | "verify" }
  | { kind: "downloading"; backend: "gpu" | "cpu"; receivedBytes: number; totalBytes: number }
  | {
      kind: "installed";
      backend: "gpu" | "cpu";
      enabled: boolean;
      runtime: "idle" | "loading" | "ready" | "unavailable";
    };

export type LocalDetector = {
  state: DetectorState; // "checking" is represented by not rendering until the first check resolves
  download(): void;
  cancelDownload(): void;
  setEnabled(on: boolean): void;
  remove(): Promise<void>;
  retry(): void;
};

export type CheckBlock = { blockId: string; text: string }; // raw extracted text of one eligible block

export type DocumentCheck = {
  status:
    | { kind: "off" }
    | { kind: "scanning"; done: number; total: number }
    | { kind: "paused"; done: number; total: number }
    | { kind: "done" };
  /** Keyed by blockId; findings' start/end are UTF-16 offsets into that block's raw `text`. */
  results: ReadonlyMap<string, ParagraphCheckResult>;
  pause(): void;
  resume(): void;
  ignore(blockId: string, findingId: string): void;
  ignoreAll(blockIds: readonly string[]): void;
  restoreAll(): void;
};

export type DocumentCheckInput = {
  viewKey: string; // document + Original/Draft; a change drops the queue at once
  blocks: readonly CheckBlock[]; // current eligible blocks; reuse a block's `text` string when unchanged
  editedBlockId: string | null; // block the caret last changed, scored first after debounce
  /** Block at the top of the editor's scroll viewport; queried only when picking the next job. */
  viewportStartBlockId?: () => string | null;
  /** Cheap direct read of a block's authorship origin for MELD telemetry. */
  originOf?: (blockId: string) => { origin: ParagraphOrigin; model?: string };
};

/** The on-screen document editor's hold on the one scheduler; see `seats.ts`. */
export type DocumentCheckSeat = {
  /** Ignored unless this seat owns the check. */
  update(input: DocumentCheckInput): void;
  release(): void;
};

export type DocumentCheckSource = {
  enlist(): DocumentCheckSeat;
  /** Listeners hear ownership changes too. */
  getOwner(): DocumentCheckSeat | null;
  subscribe(listener: () => void): () => void;
  getSnapshot(): DocumentCheck;
};
