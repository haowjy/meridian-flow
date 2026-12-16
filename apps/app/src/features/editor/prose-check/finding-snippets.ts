import type { FlaggedSpan } from "@/core/prose-check";

export type FindingSnippet = { before: string; phrase: string; after: string };

/**
 * A row's text, cut to about two lines of the bubble by length rather than by a CSS
 * clamp: a clamp hides overflow, which also clips the squiggle under the phrase.
 */
const SNIPPET_CHARS = 64;

export function clipWords(text: string, budget: number): string {
  if (budget <= 0 || text.length === 0) return "";
  if (text.length <= budget) return text;
  const cut = text.slice(0, budget);
  const space = cut.lastIndexOf(" ");
  const atWord = (space > 0 ? cut.slice(0, space) : cut).trimEnd();
  return `${atWord}…`;
}

export function strongestFinding(findings: readonly FlaggedSpan[]): FlaggedSpan | undefined {
  return findings.reduce<FlaggedSpan | undefined>(
    (best, finding) => (!best || finding.strength > best.strength ? finding : best),
    undefined,
  );
}

export function snippetForBlock(text: string): FindingSnippet {
  return {
    before: clipWords(text.replace(/\s+/g, " ").trim(), SNIPPET_CHARS),
    phrase: "",
    after: "",
  };
}

/** Leads with the flagged phrase, so the squiggle starts the row. */
export function snippetForFinding(text: string, finding: FlaggedSpan): FindingSnippet {
  const flat = (value: string) => value.replace(/\s+/g, " ");
  const lead = text.slice(0, finding.start).trimEnd();
  const before = lead === "" || /[.!?]["”’)]?$/.test(lead) ? "" : "…";
  const rawPhrase = flat(text.slice(finding.start, finding.end)).trim();
  const phraseBudget = SNIPPET_CHARS - before.length;
  if (rawPhrase.length > phraseBudget) {
    return { before, phrase: clipWords(rawPhrase, phraseBudget), after: "" };
  }
  const rest = flat(text.slice(finding.end)).trimEnd();
  const leadingSpace = rest.startsWith(" ") ? " " : "";
  const restBody = rest.trimStart();
  if (restBody === "") return { before, phrase: rawPhrase, after: "" };
  const remaining = phraseBudget - rawPhrase.length;
  if (leadingSpace.length + restBody.length <= remaining) {
    return { before, phrase: rawPhrase, after: leadingSpace + restBody };
  }
  const after =
    remaining <= leadingSpace.length + 1
      ? "…"
      : `${leadingSpace}${clipWords(restBody, remaining - leadingSpace.length)}`;
  return { before, phrase: rawPhrase, after };
}
