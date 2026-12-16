import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { MELD_MODEL_SPEC } from "./model-spec";
import type { CheckBand } from "./types";

export type CanonicalHotspot = {
  start: number;
  end: number;
  avg: number;
};

export type CanonicalizedText = {
  canonical: string;
  /** Maps each UTF-16 code unit index in `canonical` to its UTF-16 index in `raw`. */
  canonToRaw: number[];
};

const INVISIBLE_CODE_POINTS = new Set([
  0x200b, // ZERO WIDTH SPACE
  0x200c, // ZERO WIDTH NON-JOINER
  0x200d, // ZERO WIDTH JOINER
  0x2060, // WORD JOINER
  0xfeff, // BOM / ZERO WIDTH NO-BREAK SPACE
  0x00ad, // SOFT HYPHEN
  0x180e, // MONGOLIAN VOWEL SEPARATOR
]);

const TYPO_FOLD: Record<number, string> = {
  8208: "-",
  8209: "-",
  8722: "-",
  160: " ",
  8239: " ",
  8199: " ",
  8200: " ",
  8201: " ",
  8202: " ",
  8194: " ",
  8195: " ",
  12288: " ",
  8216: "'",
  8217: "'",
  8220: '"',
  8221: '"',
  8242: "'",
  8243: '"',
};

// Mirrors meld.py _HOMOGLYPH_FOLD exactly.
const HOMOGLYPH_FOLD: Record<string, string> = {
  а: "a",
  А: "A",
  Α: "A",
  В: "B",
  Β: "B",
  е: "e",
  Е: "E",
  Ε: "E",
  с: "c",
  р: "p",
  К: "K",
  Κ: "K",
  О: "O",
  Ο: "O",
  Р: "P",
  Ρ: "P",
  М: "M",
  Μ: "M",
  Н: "H",
  Η: "H",
  Т: "T",
  Τ: "T",
  Х: "X",
  Χ: "X",
  С: "C",
  у: "y",
  о: "o",
  х: "x",
  І: "I",
  Ι: "I",
  і: "i",
  Ν: "N",
  Ζ: "Z",
};

const CYRILLIC_SMALL_RE = /\p{Script=Cyrillic}/u;
const LOWERCASE_LETTER_RE = /\p{Lowercase_Letter}/u;
const LETTER_RE = /\p{L}/u;
const TRIM_EDGE_CHARS = new Set(" \t\r\n()[]{}:;,.");

const ADDED_SCAFFOLDING = new Set([
  "Overview",
  "Key points",
  "Section",
  "Point",
  "Detail",
  "Topic",
  "Let me know if you'd like more detail.",
]);

type TrackedText = {
  chars: string[];
  map: number[];
};

function blocksHomoglyphFold(ch: string): boolean {
  if (ch in HOMOGLYPH_FOLD) return false;
  return CYRILLIC_SMALL_RE.test(ch) && LOWERCASE_LETTER_RE.test(ch);
}

function foldSurfaceTracked(raw: string): TrackedText {
  const chars: string[] = [];
  const map: number[] = [];
  let hasConfusable = false;

  for (let i = 0; i < raw.length; ) {
    const cp = raw.codePointAt(i)!;
    const step = cp > 0xffff ? 2 : 1;
    if (INVISIBLE_CODE_POINTS.has(cp)) {
      i += step;
      continue;
    }
    const folded = TYPO_FOLD[cp];
    if (folded !== undefined) {
      chars.push(folded);
      map.push(i);
    } else if (step === 2) {
      chars.push(raw[i]!, raw[i + 1]!);
      map.push(i, i + 1);
    } else {
      const ch = raw[i]!;
      // Combine NFD combining marks onto the previous character so output is NFC,
      // matching MELD's tokenizer.json NFC normalizer.
      if (chars.length > 0 && /\p{M}/u.test(ch)) {
        const prev = chars[chars.length - 1]!;
        const combined = (prev + ch).normalize("NFC");
        if (combined.length === 1) {
          chars[chars.length - 1] = combined;
          i += step;
          continue;
        }
      }
      if (ch in HOMOGLYPH_FOLD) hasConfusable = true;
      chars.push(ch);
      map.push(i);
    }
    i += step;
  }

  if (!hasConfusable) return { chars, map };

  // Fold mixed-script confusables token by token, matching meld.py's _fold_token.
  let idx = 0;
  while (idx < chars.length) {
    if (/\s/.test(chars[idx]!)) {
      idx++;
      continue;
    }
    const start = idx;
    let tokHasConfusable = false;
    let tokBlocked = false;
    while (idx < chars.length && !/\s/.test(chars[idx]!)) {
      const ch = chars[idx]!;
      if (ch in HOMOGLYPH_FOLD) tokHasConfusable = true;
      else if (blocksHomoglyphFold(ch)) tokBlocked = true;
      idx++;
    }
    if (tokHasConfusable && !tokBlocked) {
      for (let j = start; j < idx; j++) {
        const rep = HOMOGLYPH_FOLD[chars[j]!];
        if (rep !== undefined) chars[j] = rep;
      }
    }
  }

  return { chars, map };
}

function stripRegexKeepGroup(
  tracked: TrackedText,
  regex: RegExp,
  groupIndex: number | null,
): TrackedText {
  const str = tracked.chars.join("");
  regex.lastIndex = 0;
  const chars: string[] = [];
  const map: number[] = [];
  let last = 0;
  let match = regex.exec(str);

  while (match !== null) {
    const mStart = match.index;
    const mEnd = mStart + match[0].length;
    for (let i = last; i < mStart; i++) {
      chars.push(tracked.chars[i]!);
      map.push(tracked.map[i]!);
    }
    if (groupIndex !== null && match[groupIndex] !== undefined) {
      const gText = match[groupIndex];
      const gOffset = match[0].indexOf(gText);
      const gStart = mStart + gOffset;
      const gEnd = gStart + gText.length;
      for (let i = gStart; i < gEnd; i++) {
        chars.push(tracked.chars[i]!);
        map.push(tracked.map[i]!);
      }
    }
    last = mEnd;
    if (match[0].length === 0) regex.lastIndex++;
    match = regex.exec(str);
  }

  if (last === 0) return tracked;
  for (let i = last; i < tracked.chars.length; i++) {
    chars.push(tracked.chars[i]!);
    map.push(tracked.map[i]!);
  }
  return { chars, map };
}

const FENCE_LINE_RE = /^[ \t]*```.*$/gm;
const LINK_RE = /\[([^\]\n]*)\]\([^)\n]*\)/g;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const EMPH_RE = /(\*\*\*|\*\*|__)(?=\S)([\s\S]+?)(?<=\S)\1/g;
const LINE_PREFIX_RES = [
  /^[ \t]{0,3}#{1,6}[ \t]+/,
  /^[ \t]{0,3}>[ \t]?/,
  /^[ \t]{0,3}(?:[-*+]|•|\u{1f539}|✅|\u{1f4cc}|➡️)[ \t]+/u,
  /^\d{1,3}[.)][ \t]+/,
];
const TABLE_SEP_RE = /^[ \t]{0,3}\|?[\s:|-]*-{2,}[\s:|-]*\|?[\s:|-]*$/;

/**
 * Mirrors meld.py `canonicalize()` while preserving a UTF-16 offset map (`canonToRaw`)
 * back into the raw input string.
 */
export function canonicalizeForMeld(raw: string): CanonicalizedText {
  if (!raw) return { canonical: "", canonToRaw: [] };

  let tracked = foldSurfaceTracked(raw);
  tracked = stripRegexKeepGroup(tracked, FENCE_LINE_RE, null);
  tracked = stripRegexKeepGroup(tracked, LINK_RE, 1);
  tracked = stripRegexKeepGroup(tracked, INLINE_CODE_RE, 1);
  for (let pass = 0; pass < 3; pass++) {
    const prevLen = tracked.chars.length;
    tracked = stripRegexKeepGroup(tracked, EMPH_RE, 2);
    if (tracked.chars.length === prevLen) break;
  }

  // Split into lines while tracking each line's start/end in `tracked`.
  type LineSpan = { chars: string[]; map: number[]; newlineRawIdx: number };
  const lines: LineSpan[] = [];
  let lineStart = 0;
  for (let i = 0; i <= tracked.chars.length; i++) {
    if (i === tracked.chars.length || tracked.chars[i] === "\n") {
      const lineChars = tracked.chars.slice(lineStart, i);
      const lineMap = tracked.map.slice(lineStart, i);
      const nlRaw =
        i < tracked.chars.length
          ? tracked.map[i]!
          : lineMap.length > 0
            ? lineMap[lineMap.length - 1]!
            : 0;
      lines.push({ chars: lineChars, map: lineMap, newlineRawIdx: nlRaw });
      lineStart = i + 1;
    }
  }

  const normalizedLines: LineSpan[] = [];
  for (const line of lines) {
    let lChars = line.chars;
    let lMap = line.map;
    let lStr = lChars.join("");

    if (TABLE_SEP_RE.test(lStr)) continue;

    for (const prefixRe of LINE_PREFIX_RES) {
      const m = prefixRe.exec(lStr);
      if (m) {
        lChars = lChars.slice(m[0].length);
        lMap = lMap.slice(m[0].length);
        lStr = lChars.join("");
        break;
      }
    }

    // Collapse [ \t]+ to single " " and trim ends.
    const outChars: string[] = [];
    const outMap: number[] = [];
    let inWs = false;
    for (let i = 0; i < lChars.length; i++) {
      const ch = lChars[i]!;
      if (ch === " " || ch === "\t" || ch === "\r") {
        if (!inWs && outChars.length > 0) {
          outChars.push(" ");
          outMap.push(lMap[i]!);
        }
        inWs = true;
      } else {
        inWs = false;
        outChars.push(ch);
        outMap.push(lMap[i]!);
      }
    }
    while (outChars.length > 0 && outChars[outChars.length - 1] === " ") {
      outChars.pop();
      outMap.pop();
    }

    const bare = outChars
      .join("")
      .replace(/\s*\d+\s*$/, "")
      .trim()
      .replace(/:+$/, "");
    if (bare && ADDED_SCAFFOLDING.has(bare)) continue;

    normalizedLines.push({ chars: outChars, map: outMap, newlineRawIdx: line.newlineRawIdx });
  }

  // Group non-empty lines into paragraphs joined by " ", paragraphs joined by "\n\n".
  const outChars: string[] = [];
  const outMap: number[] = [];
  let inPara = false;
  let hasPara = false;
  let lastNlRaw = 0;

  for (const line of normalizedLines) {
    if (line.chars.length > 0) {
      if (!inPara) {
        if (hasPara) {
          outChars.push("\n", "\n");
          outMap.push(lastNlRaw, lastNlRaw);
        }
        inPara = true;
        hasPara = true;
      } else {
        outChars.push(" ");
        outMap.push(lastNlRaw);
      }
      for (let i = 0; i < line.chars.length; i++) {
        outChars.push(line.chars[i]!);
        outMap.push(line.map[i]!);
      }
    } else if (inPara) {
      inPara = false;
    }
    lastNlRaw = line.newlineRawIdx;
  }

  return { canonical: outChars.join(""), canonToRaw: outMap };
}

const COMBINING_MARK_RE = /\p{M}/u;

/**
 * Maps a `[start, end)` UTF-16 span in canonical text back to `[rawStart, rawEnd)` in raw text.
 * `canonToRaw` holds where each canonical character starts in `raw`; a character
 * composed from NFD marks (`e` + U+0301 -> `é`) ends after its marks.
 */
export function mapCanonicalSpanToRaw(
  start: number,
  end: number,
  canonToRaw: readonly number[],
  raw: string,
): [number, number] {
  if (canonToRaw.length === 0 || start >= end || start < 0) return [0, 0];
  const clampedStart = Math.min(start, canonToRaw.length - 1);
  const clampedLast = Math.min(end - 1, canonToRaw.length - 1);
  const rawStart = canonToRaw[clampedStart]!;
  let rawEnd = Math.max(rawStart, canonToRaw[clampedLast]! + 1);
  while (rawEnd < raw.length && COMBINING_MARK_RE.test(raw[rawEnd]!)) rawEnd++;
  return [rawStart, Math.min(raw.length, rawEnd)];
}

export function countProseWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let count = 0;
  let inWord = false;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    const isWs =
      code === 32 ||
      code === 9 ||
      code === 10 ||
      code === 13 ||
      code === 160 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x202f ||
      code === 0x3000;
    if (isWs) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count++;
    }
  }
  return count;
}

export function poolMeldScore(contentScores: ArrayLike<number>, rho = MELD_MODEL_SPEC.rho): number {
  const n = contentScores.length;
  if (n === 0) return 0;
  const sorted = new Float64Array(n);
  for (let i = 0; i < n; i++) sorted[i] = contentScores[i]!;
  sorted.sort();
  const k = Math.max(1, Math.ceil(n * rho));
  let sum = 0;
  for (let i = n - k; i < n; i++) sum += sorted[i]!;
  return sum / k;
}

export function scoreToProbability(score: number): number {
  return 1 / (1 + Math.exp(-score));
}

export function probabilityToPercent(pAi: number): number {
  return Math.round(pAi * 100);
}

export function percentToBand(percent: number): CheckBand {
  if (percent >= 80) return "high";
  if (percent >= 50) return "moderate";
  return "low";
}

export function probabilityToBand(pAi: number): CheckBand {
  return percentToBand(probabilityToPercent(pAi));
}

const utf8Encoder = new TextEncoder();

export function sha256Hex(text: string): string {
  return bytesToHex(sha256(utf8Encoder.encode(text)));
}

// GPT-2 byte-level BPE unicode-char -> byte lookup (256 entries).
const GPT2_BYTE_DECODER: Map<string, number> = (() => {
  const bs: number[] = [];
  for (let i = 33; i <= 126; i++) bs.push(i);
  for (let i = 161; i <= 172; i++) bs.push(i);
  for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice();
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) {
      bs.push(b);
      cs.push(256 + n);
      n++;
    }
  }
  const map = new Map<string, number>();
  for (let i = 0; i < cs.length; i++) {
    map.set(String.fromCharCode(cs[i]!), bs[i]!);
  }
  return map;
})();

/**
 * Reconstructs exact UTF-16 `[start, end]` character offsets in `canonicalText` for each
 * GPT-2 byte-level BPE token, without decoding tokens individually or calling `indexOf`.
 *
 * Returns `[]` on any byte-cursor mismatch rather than emitting shifted underlines.
 */
export function reconstructUtf16Offsets(
  canonicalText: string,
  tokens: readonly string[],
  truncated = false,
): [number, number][] {
  if (tokens.length === 0) return [];
  const totalBytes = utf8Encoder.encode(canonicalText).length;
  if (totalBytes === 0) return [];

  const byteToUtf16Start = new Int32Array(totalBytes + 1);
  const byteToUtf16End = new Int32Array(totalBytes + 1);

  let utf16Pos = 0;
  let bytePos = 0;
  for (const ch of canonicalText) {
    const bLen = utf8Encoder.encode(ch).length;
    const utf16End = utf16Pos + ch.length;
    for (let b = 0; b < bLen; b++) {
      byteToUtf16Start[bytePos + b] = utf16Pos;
      byteToUtf16End[bytePos + b] = utf16End;
    }
    bytePos += bLen;
    utf16Pos = utf16End;
  }
  byteToUtf16Start[totalBytes] = utf16Pos;
  byteToUtf16End[totalBytes] = utf16Pos;

  const offsets: [number, number][] = [];
  let byteCursor = 0;

  for (const token of tokens) {
    let bLen = 0;
    let isSpecial = false;
    for (const ch of token) {
      if (!GPT2_BYTE_DECODER.has(ch)) {
        isSpecial = true;
        break;
      }
      bLen++;
    }
    if (isSpecial || bLen === 0) {
      const pos = byteToUtf16Start[byteCursor] ?? utf16Pos;
      offsets.push([pos, pos]);
      continue;
    }
    if (byteCursor + bLen > totalBytes) return [];
    const start = byteToUtf16Start[byteCursor]!;
    const end = byteToUtf16End[byteCursor + bLen - 1]!;
    offsets.push([start, end]);
    byteCursor += bLen;
  }

  const valid = truncated ? byteCursor > 0 && byteCursor <= totalBytes : byteCursor === totalBytes;
  if (!valid) return [];

  return offsets;
}

/**
 * Slides a 4-token window over content `c_tok` scores, snaps to word boundaries in
 * canonical UTF-16 coordinates, and returns up to `limit` non-overlapping hotspot spans.
 * The highest window is always returned, even under `floor`: a paragraph scoring 50%+ can
 * have no window that clears it, and the underline is that paragraph's only mark.
 */
export function extractMeldHotspots(
  canonicalText: string,
  offsets: readonly [number, number][],
  contentScores: ArrayLike<number>,
  options: { limit?: number; window?: number; floor?: number } = {},
): CanonicalHotspot[] {
  const limit = options.limit ?? 4;
  const window = options.window ?? 4;
  const floor = options.floor ?? 0.5;
  const n = Math.min(offsets.length, contentScores.length);
  if (n === 0) return [];

  const effectiveWindow = Math.min(window, n);
  const candidates: CanonicalHotspot[] = [];

  for (let i = 0; i <= n - effectiveWindow; i++) {
    let start = offsets[i]?.[0];
    let end = offsets[i + effectiveWindow - 1]?.[1];
    if (end <= start) continue;

    while (start > 0 && !/\s/.test(canonicalText[start - 1]!)) start--;
    while (end < canonicalText.length && !/\s/.test(canonicalText[end]!)) end++;

    while (start < end && TRIM_EDGE_CHARS.has(canonicalText[start]!)) start++;
    while (end > start && TRIM_EDGE_CHARS.has(canonicalText[end - 1]!)) end--;

    if (end - start < 6) continue;

    let sum = 0;
    for (let j = 0; j < effectiveWindow; j++) sum += contentScores[i + j]!;
    const avg = sum / effectiveWindow;

    const phrase = canonicalText.slice(start, end);
    if (!LETTER_RE.test(phrase)) continue;

    candidates.push({ start, end, avg });
  }

  candidates.sort((a, b) => b.avg - a.avg);

  const picked: CanonicalHotspot[] = [];
  for (const cand of candidates) {
    if (picked.length > 0 && cand.avg < floor) break;
    if (picked.some((u) => !(cand.end <= u.start || cand.start >= u.end))) continue;
    picked.push(cand);
    if (picked.length >= limit) break;
  }
  return picked;
}
