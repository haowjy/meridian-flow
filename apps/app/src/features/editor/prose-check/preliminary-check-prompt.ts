import type { FlaggedSpan, ParagraphCheckResult } from "@/core/prose-check";

export type PreliminaryCheckParagraph = {
  paragraphNumber: number;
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

function trimExcerpt(value: string): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_SNIPPET_CHARS) return clean;
  return `${clean.slice(0, MAX_SNIPPET_CHARS - 1).trimEnd()}…`;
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
  const count = input.paragraphs.length;
  const single = count === 1 ? input.paragraphs[0] : null;

  const summary = single
    ? `Preliminary AI check: ${title} (Paragraph ${single.paragraphNumber})`
    : `Preliminary AI check: ${title} (${count} ${count === 1 ? "paragraph" : "paragraphs"})`;

  const intro = single
    ? `Preliminary AI-cadence check on ${title}, Paragraph ${single.paragraphNumber} (local detector).`
    : `Preliminary AI-cadence check on ${title} (local detector).`;

  const guidance =
    "These scores are surface-phrasing signals only, not verdicts: human prose can score high, and AI prose can score low. Re-read each flagged passage aloud in context, judge whether reading confirms a real cadence issue, and revise only where it does. Keep clarity, facts, and voice intact even if a score stays high.";

  const lines = input.paragraphs.map((item) => {
    const pct = Math.round((item.result.meld?.pAi ?? 0) * 100);
    const truncatedNote =
      item.result.meld?.truncated && input.backend === "cpu"
        ? "; first ~200 words scored on CPU"
        : "";

    if (item.focusFinding) {
      return `- Paragraph ${item.paragraphNumber} (${pct}% AI signal${truncatedNote}): flagged phrase "${trimExcerpt(item.focusFinding.excerpt)}"`;
    }

    if (item.result.findings.length > 0) {
      const phrases = item.result.findings
        .map((span) => `"${trimExcerpt(span.excerpt)}"`)
        .join(", ");
      return `- Paragraph ${item.paragraphNumber} (${pct}% AI signal${truncatedNote}; flagged phrases: ${phrases})`;
    }

    return `- Paragraph ${item.paragraphNumber} (${pct}% AI signal${truncatedNote}): "${trimExcerpt(item.text)}"`;
  });

  return {
    summary,
    text: `${intro}\n${guidance}\n\n${lines.join("\n")}`,
  };
}
