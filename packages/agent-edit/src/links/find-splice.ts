import type { ParsedContentWithSpans, PMNode } from "@meridian/markup";
import type { LinkOccurrence } from "@meridian/markup/links";
import { walkLinkOccurrences } from "@meridian/markup/links";
import type { OccurrenceAttrs } from "./occurrences.js";
import { rebuildOccurrences } from "./occurrences.js";

export interface SpliceCut {
  old: { start: number; end: number };
  new: { start: number; end: number };
}

export interface SpliceRestoreInput {
  oldGroup: readonly PMNode[];
  oldText: string;
  oldSpans: ParsedContentWithSpans["spans"];
  newText: string;
  parsed: ParsedContentWithSpans;
  cuts: readonly SpliceCut[];
  assignOccurrences(
    old: readonly LinkOccurrence[],
    written: readonly LinkOccurrence[],
  ): OccurrenceAttrs[];
}

export type SpliceFallback = "misaligned" | "coarse-spans" | "surroundings-reparsed";

export function restoreOutsideSplice(
  input: SpliceRestoreInput,
): { nodes: PMNode[] } | { fallback: SpliceFallback } {
  const oldOccurrences = walkLinkOccurrences(input.oldGroup);
  const { oldSpans, parsed } = input;
  const { newText } = input;
  const blocks = parsed.blocks;
  const newOccurrences = walkLinkOccurrences(blocks);
  if (oldSpans.length !== oldOccurrences.length || parsed.spans.length !== newOccurrences.length)
    return { fallback: "misaligned" };
  if (coarse(oldSpans, input.oldText) || coarse(parsed.spans, newText))
    return { fallback: "coarse-spans" };

  const attrs: (OccurrenceAttrs | null)[] = newOccurrences.map(() => null);
  const insideOld: LinkOccurrence[] = [];
  const insideWritten: LinkOccurrence[] = [];
  const writtenIndexes: number[] = [];
  const oldWindows = unchangedWindows(
    oldSpans,
    input.cuts.map((cut) => cut.old),
  );
  const newWindows = unchangedWindows(
    parsed.spans,
    input.cuts.map((cut) => cut.new),
  );

  let oldIndex = 0;
  let newIndex = 0;
  while (oldIndex < oldOccurrences.length || newIndex < newOccurrences.length) {
    const old = oldWindows[oldIndex];
    const next = newWindows[newIndex];
    if (old === null) {
      insideOld.push(oldOccurrences[oldIndex++]);
    } else if (next === null) {
      insideWritten.push(newOccurrences[newIndex]);
      writtenIndexes.push(newIndex++);
    } else {
      if (
        !old ||
        !next ||
        old.window !== next.window ||
        old.start !== next.start ||
        old.end !== next.end ||
        oldOccurrences[oldIndex].kind !== newOccurrences[newIndex].kind
      )
        return { fallback: "surroundings-reparsed" };
      attrs[newIndex++] = oldOccurrences[oldIndex++].attrs;
    }
  }
  const assigned = input.assignOccurrences(insideOld, insideWritten);
  assigned.forEach((value, offset) => {
    attrs[writtenIndexes[offset]] = value;
  });
  return { nodes: rebuildOccurrences(blocks, newOccurrences, attrs) };
}

function unchangedWindows(
  spans: readonly { start: number; end: number }[],
  cuts: readonly { start: number; end: number }[],
): ({ window: number; start: number; end: number } | null)[] {
  let window = 0;
  return spans.map(({ start, end }) => {
    while (window < cuts.length && cuts[window].end <= start) window++;
    if (window < cuts.length && cuts[window].start < end) return null;
    const base = cuts[window - 1]?.end ?? 0;
    return { window, start: start - base, end: end - base };
  });
}

function coarse(spans: readonly { start: number; end: number }[], text: string): boolean {
  return spans.length > 0 && spans.every((span) => span.start === 0 && span.end === text.length);
}
