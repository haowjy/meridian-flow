export type CheckBand = "low" | "moderate" | "high";

export type FlaggedSpan = {
  id: string;
  /** UTF-16 character offsets in the block's extracted plain text (mapped to PM positions). */
  start: number;
  end: number;
  excerpt: string;
  /** Short title shown in popover ("Elevated phrasing signal"). */
  label: string;
  /** Per-span mean c_tok logit. */
  strength: number;
};

export type ParagraphCheckResult = {
  blockId: string;
  textHash: string;
  wordCount: number;
  status: "too_short" | "queued" | "scoring" | "scored" | "stale";
  meld?: {
    modelVersion: string;
    maxTokens: number;
    truncated: boolean;
    score: number;
    pAi: number;
    band: CheckBand;
  };
  findings: readonly FlaggedSpan[];
};
