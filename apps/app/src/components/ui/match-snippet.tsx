import type { ReactNode } from "react";

/** Text kept before the first match, in half-width characters, so a narrow row still shows it. */
const LEAD_WIDTH = 16;
/** Full-width scripts (CJK, kana, hangul, full-width forms) take two half-width columns. */
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/**
 * A search result's matching text with its matches marked, as inline content for a row's
 * second line (`ListRow` `detail`). `highlights` are `[start, end)` UTF-16 offsets into `snippet`.
 */
export function MatchSnippet({
  snippet,
  highlights,
}: {
  snippet: string;
  highlights: readonly (readonly [number, number])[];
}) {
  const cut = leadCut(snippet, highlights[0]?.[0] ?? 0);
  const parts: ReactNode[] = cut > 0 ? ["…"] : [];
  let at = cut;
  for (const [start, end] of highlights) {
    if (end <= at) continue;
    const from = Math.max(start, at);
    if (from > at) parts.push(snippet.slice(at, from));
    parts.push(
      <mark key={from} className="bg-transparent font-medium text-foreground">
        {snippet.slice(from, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(snippet.slice(at));
  return <>{parts}</>;
}

function leadCut(snippet: string, firstMatch: number): number {
  let width = 0;
  let cut = firstMatch;
  while (cut > 0 && width < LEAD_WIDTH) {
    cut -= 1;
    width += WIDE.test(snippet.charAt(cut)) ? 2 : 1;
  }
  if (cut === 0) return 0;
  const space = snippet.indexOf(" ", cut);
  if (space !== -1 && space < firstMatch) return space + 1;
  // No word break near the match (Chinese, or one long word): cut mid-text, never mid-character.
  const code = snippet.charCodeAt(cut);
  return code >= 0xdc00 && code <= 0xdfff ? cut + 1 : cut;
}
