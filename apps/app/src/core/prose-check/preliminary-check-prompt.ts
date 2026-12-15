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
  backend: "gpu" | "cpu" | null;
};

export type PreliminaryCheckTurn = {
  summary: string;
  text: string;
};

const MAX_SNIPPET_CHARS = 120;
const MAX_OPENING_CHARS = 72;

function trimExcerpt(value: string, maxChars = MAX_SNIPPET_CHARS): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Formats the collapsed `FoldedOccurrence` payload for both "Send findings to chat"
 * (whole document) and finding popover "Ask AI" (single paragraph/finding).
 *
 * Wording follows `.agy/skills/ai-checker/SKILL.md` and `information-architecture.md` §3.5:
 * scores are preliminary surface-phrasing signals only, never verdicts.
 */
export function formatPreliminaryCheckTurn(
  input: PreliminaryCheckPromptInput,
): PreliminaryCheckTurn {
  const title = input.documentTitle.trim() || "this document";
  const ordered = [...input.paragraphs].sort((a, b) => a.paragraphNumber - b.paragraphNumber);
  const count = ordered.length;
  const single = count === 1 ? ordered[0] : null;

  const summary = single
    ? `Preliminary AI check: ${title} (Paragraph ${single.paragraphNumber})`
    : `Preliminary AI check: ${title} (${count} ${count === 1 ? "paragraph" : "paragraphs"})`;

  const intro = single
    ? `Preliminary AI-cadence check on ${title}, Paragraph ${single.paragraphNumber} (local detector).`
    : `Preliminary AI-cadence check on ${title} (local detector).`;

  const guidance =
    "These scores are surface-phrasing signals only, not verdicts: human prose can score high, and AI prose can score low. " +
    "Long documents attached to a message only pre-load their opening blocks; use the `read` tool with `in: [start, end]` (or `grep` on a paragraph's opening words) to read any listed paragraphs beyond what is shown before replying. " +
    "Re-read each flagged passage aloud in context, judge whether reading confirms a real cadence issue, and revise only where it does. Keep clarity, facts, and voice intact even if a score stays high.";

  const lines = ordered.map((item) => {
    const pct = Math.round((item.result.meld?.pAi ?? 0) * 100);
    const blockNote =
      item.blockNumber !== undefined && item.blockNumber !== item.paragraphNumber
        ? `block ${item.blockNumber}, `
        : "";
    const truncatedNote =
      item.result.meld?.truncated && input.backend === "cpu"
        ? "; first ~200 words scored on CPU"
        : "";
    const opening = trimExcerpt(item.text, MAX_OPENING_CHARS);

    if (item.focusFinding) {
      return `- Paragraph ${item.paragraphNumber} (${blockNote}${pct}% AI signal${truncatedNote}; starts "${opening}"): flagged phrase "${trimExcerpt(item.focusFinding.excerpt)}"`;
    }

    if (item.result.findings.length > 0) {
      const phrases = item.result.findings
        .map((span) => `"${trimExcerpt(span.excerpt)}"`)
        .join(", ");
      return `- Paragraph ${item.paragraphNumber} (${blockNote}${pct}% AI signal${truncatedNote}; starts "${opening}"): flagged phrases ${phrases}`;
    }

    return `- Paragraph ${item.paragraphNumber} (${blockNote}${pct}% AI signal${truncatedNote}): "${trimExcerpt(item.text)}"`;
  });

  return {
    summary,
    text: `${intro}\n${guidance}\n\n${lines.join("\n")}`,
  };
}
