export type PreliminaryCheckParagraph = {
  paragraphIndex: number; // 1-based paragraph number in the open document
  pAi: number; // 0..1
  excerpts: readonly string[];
  truncated?: boolean;
};

export type PreliminaryCheckTurn = {
  summary: string;
  text: string;
};

/**
 * Formats the `{ summary, text }` payload for a collapsed `FoldedOccurrence` chat turn,
 * matching `.agy/skills/ai-checker/SKILL.md`: preliminary surface-phrasing signal only,
 * never a verdict.
 */
export function formatPreliminaryCheckTurn(input: {
  documentTitle: string;
  paragraphs: readonly PreliminaryCheckParagraph[];
}): PreliminaryCheckTurn {
  const count = input.paragraphs.length;
  const noun = count === 1 ? "paragraph" : "paragraphs";
  const summary = `Preliminary AI check: ${input.documentTitle} (${count} ${noun})`;

  const lines: string[] = [
    `Preliminary AI-cadence check on ${input.documentTitle} (local detector).`,
    "These scores are surface-phrasing signals only, not verdicts: human prose can score high, and AI prose can score low. Re-read each flagged passage in context, judge whether there is a real cadence issue, and revise only where reading confirms one. Keep clarity, facts, and voice intact even if a score stays high.",
    "",
  ];

  for (const para of input.paragraphs) {
    const pct = Math.round(para.pAi * 100);
    const phrases =
      para.excerpts.length > 0
        ? `; flagged phrases: ${para.excerpts.map((e) => `"${e}"`).join(", ")}`
        : "";
    const truncNote = para.truncated ? " (first ~200 words scored)" : "";
    lines.push(`Paragraph ${para.paragraphIndex} (${pct}% AI signal${truncNote}${phrases})`);
  }

  return {
    summary: summary.slice(0, 240),
    text: lines.join("\n"),
  };
}
