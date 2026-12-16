export const SEARCH_SNIPPET_CHARS = 160;

const WHITESPACE_RUNS = /\p{White_Space}+/gu;
const WHITESPACE = /^\p{White_Space}$/u;

/**
 * Each code point's simple lower case, as Postgres's `pg_c_utf8` lower() gives it. A code
 * point's full lower case is longer only for U+0130 (İ → i + combining dot), whose simple form
 * is that first code point; lowering one code point at a time also skips final-sigma context.
 */
function lowerCodePoints(text: string): string {
  let lowered = "";
  for (const codePoint of text) {
    lowered += String.fromCodePoint(codePoint.toLowerCase().codePointAt(0) as number);
  }
  return lowered;
}

/** `searchNormalizedSql` in `@meridian/database`, step for step; change both together. */
export function normalizeSearchText(text: string): string {
  return lowerCodePoints(text.normalize("NFKC")).replace(WHITESPACE_RUNS, " ");
}

export function searchTextMatches(text: string, query: string): boolean {
  const needle = normalizeSearchText(query);
  return needle.length > 0 && normalizeSearchText(text).includes(needle);
}

export interface SearchSnippet {
  snippet: string;
  /** `[start, end)` offsets into `snippet`, in UTF-16 code units. */
  highlights: Array<[number, number]>;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/**
 * Cuts a window of `text` around the first match of `query`, with every match in the window
 * as a highlight range. Matching is on normalized text; the snippet shows the original
 * characters (whitespace runs collapsed), so ranges map whole graphemes back to the original.
 */
export function searchSnippet(
  text: string,
  query: string,
  maxChars = SEARCH_SNIPPET_CHARS,
): SearchSnippet | null {
  const needle = normalizeSearchText(query);
  if (needle.length === 0) return null;
  const display = text.replace(WHITESPACE_RUNS, " ").trim();
  if (!normalizeSearchText(display).includes(needle)) return null;

  const segmentStarts: number[] = [];
  const segmentOfNormalized: number[] = [];
  let normalized = "";
  for (const { segment, index } of graphemes.segment(display)) {
    for (const codePoint of lowerCodePoints(segment.normalize("NFKC"))) {
      const unit = WHITESPACE.test(codePoint) ? " " : codePoint;
      if (unit === " " && normalized.endsWith(" ")) continue;
      for (let i = 0; i < unit.length; i += 1) segmentOfNormalized.push(segmentStarts.length);
      normalized += unit;
    }
    segmentStarts.push(index);
  }
  segmentStarts.push(display.length);

  const matches: Array<[number, number]> = [];
  for (
    let at = normalized.indexOf(needle);
    at !== -1;
    at = normalized.indexOf(needle, at + needle.length)
  ) {
    const first = segmentOfNormalized[at] ?? 0;
    const last = segmentOfNormalized[at + needle.length - 1] ?? first;
    const from = segmentStarts[first] ?? 0;
    const to = segmentStarts[last + 1] ?? display.length;
    // Two matches inside one grapheme (a ligature such as ﬃ) map to the same range.
    const previous = matches.at(-1);
    if (previous && from <= previous[1]) previous[1] = Math.max(previous[1], to);
    else matches.push([from, to]);
  }
  // Normalizing graphemes one by one can miss a match whole-text normalization finds
  // (a character whose NFKC form contains a space); show the text's start without ranges.
  const [firstStart, firstEnd] = matches[0] ?? [0, 0];

  let start = 0;
  let end = display.length;
  if (display.length > maxChars) {
    const half = Math.floor((maxChars - (firstEnd - firstStart)) / 2);
    const context = Math.max(0, firstStart - Math.max(half, 20), firstEnd - maxChars);
    start = snapToSegment(segmentStarts, Math.min(firstStart, context));
    end = Math.max(
      firstEnd,
      snapToSegment(segmentStarts, Math.min(display.length, start + maxChars)),
    );
  }
  const lead = display.slice(start, end).match(/^ */u)?.[0].length ?? 0;
  const body = display.slice(start + lead, end).trimEnd();
  const prefix = start > 0 ? "…" : "";
  const shift = start + lead - prefix.length;
  const highlights = matches.flatMap(([from, to]): Array<[number, number]> => {
    const clippedFrom = Math.max(from, start + lead);
    const clippedTo = Math.min(to, start + lead + body.length);
    return clippedFrom < clippedTo ? [[clippedFrom - shift, clippedTo - shift]] : [];
  });
  return { snippet: `${prefix}${body}${end < display.length ? "…" : ""}`, highlights };
}

function snapToSegment(segmentStarts: readonly number[], offset: number): number {
  let low = 0;
  let high = segmentStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if ((segmentStarts[mid] ?? 0) <= offset) low = mid;
    else high = mid - 1;
  }
  return segmentStarts[low] ?? 0;
}
