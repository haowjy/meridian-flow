import { MELD_MODEL_SPEC } from "./model-spec";
import type { FlaggedSpan, ParagraphCheckResult } from "./types";

export type PreliminaryCheckParagraph = {
  paragraphNumber: number;
  /** 1-based document block number matching the `read` tool, when different from `paragraphNumber`. */
  blockNumber?: number;
  text: string;
  result: ParagraphCheckResult;
  /** When set, narrows the prompt to one specific finding inside the paragraph. */
  focusFinding?: FlaggedSpan | null;
};

export type PreliminaryCheckPromptInput = {
  documentTitle: string;
  paragraphs: readonly PreliminaryCheckParagraph[];
};

export type PreliminaryCheckTurn = {
  summary: string;
  text: string;
};

const MAX_PHRASE_CHARS = 60;
const MAX_TEXT_CHARS = 100;

function trimExcerpt(value: string, maxChars: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Formats the collapsed `FoldedOccurrence` payload for both the AI check bubble's "Ask AI about all"
 * (whole document) and the finding card's "Ask AI" (one finding).
 *
 * The quoted phrases are what the agent greps for, so a paragraph's text is quoted only when it has
 * no flagged phrase. The not-a-verdict guidance lives here, not on screen.
 */
export function formatPreliminaryCheckTurn(
  input: PreliminaryCheckPromptInput,
): PreliminaryCheckTurn {
  const title = input.documentTitle.trim() || "this document";
  const ordered = [...input.paragraphs].sort((a, b) => a.paragraphNumber - b.paragraphNumber);
  const count = ordered.length;
  const single = count === 1 ? ordered[0] : null;

  const summary = single
    ? `AI check: ${title} (Paragraph ${single.paragraphNumber})`
    : `AI check: ${title} (${count} paragraphs)`;

  const intro = single
    ? `AI check on ${title}: Paragraph ${single.paragraphNumber} may read as AI-written.`
    : `AI check on ${title}: ${count} paragraphs may read as AI-written.`;

  const guidance =
    "Scores are not verdicts. Re-read each in context and revise only where it reads stiff, keeping facts and voice. " +
    "Find paragraphs past the preloaded opening with `read` (`in: [start, end]`) or `grep` on a quoted phrase.";

  const lines = ordered.map((item) => {
    const pct = Math.round((item.result.meld?.pAi ?? 0) * 100);
    const block =
      item.blockNumber !== undefined && item.blockNumber !== item.paragraphNumber
        ? ` (block ${item.blockNumber})`
        : "";
    const partial =
      item.result.meld?.truncated && item.result.meld.maxTokens <= MELD_MODEL_SPEC.maxTokensCpu
        ? ", first ~200 words"
        : "";
    const spans = item.focusFinding ? [item.focusFinding] : item.result.findings;
    const quoted =
      spans.length > 0
        ? spans.map((span) => `"${trimExcerpt(span.excerpt, MAX_PHRASE_CHARS)}"`).join(", ")
        : `"${trimExcerpt(item.text, MAX_TEXT_CHARS)}"`;
    return `- Paragraph ${item.paragraphNumber}${block}, ${pct}%${partial}: ${quoted}`;
  });

  return {
    summary,
    text: `${intro} ${guidance}\n\n${lines.join("\n")}`,
  };
}
