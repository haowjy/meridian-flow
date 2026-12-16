import type { CanonicalHotspot } from "./meld-math";
import { MELD_MODEL_SPEC } from "./model-spec";

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function pickWordSpan(
  text: string,
  fraction: number,
  words: number,
): { start: number; end: number } | null {
  const tokens: Array<{ start: number; end: number }> = [];
  for (const m of text.matchAll(/\S+/g)) {
    tokens.push({ start: m.index, end: m.index + m[0].length });
  }
  if (tokens.length === 0) return null;
  const count = Math.min(words, tokens.length);
  const maxIdx = Math.max(0, tokens.length - count);
  const idx = Math.min(maxIdx, Math.floor(maxIdx * fraction));
  return { start: tokens[idx]!.start, end: tokens[idx + count - 1]!.end };
}

/**
 * Deterministic, model-free scorer used only when `DEBUG_FEATURE_ALLOWED` and
 * `localStorage["flow:prose-check-fake"] === "1"` are both set. Runs behind the
 * real scheduler and ignore store, bypassing the IndexedDB score cache.
 */
export function scoreParagraphFake(canonicalText: string): {
  score: number;
  truncated: boolean;
  canonicalHotspots: CanonicalHotspot[];
  backend: "gpu";
  maxTokens: number;
  ms: number;
  fake: true;
} {
  const hash = fnv1a(canonicalText);
  const tweak = (hash >>> 4) % 6;
  let score: number;
  switch (hash % 5) {
    case 0:
      score = -1.7 + tweak * 0.12;
      break;
    case 1:
      score = -0.85 + tweak * 0.09;
      break;
    case 2:
      score = 0.2 + tweak * 0.09;
      break;
    case 3:
      score = 0.72 + tweak * 0.1;
      break;
    default:
      score = 1.55 + tweak * 0.18;
      break;
  }

  const canonicalHotspots: CanonicalHotspot[] = [];
  if (score >= 0) {
    const first = pickWordSpan(canonicalText, 0.25, 5);
    if (first) canonicalHotspots.push({ start: first.start, end: first.end, avg: score });
    if (canonicalText.length >= 280 && (hash >>> 8) % 2 === 0) {
      const second = pickWordSpan(canonicalText, 0.72, 4);
      if (second && (!first || second.start > first.end)) {
        canonicalHotspots.push({ start: second.start, end: second.end, avg: score * 0.9 });
      }
    }
  }

  return {
    score,
    truncated: false,
    canonicalHotspots,
    backend: "gpu",
    maxTokens: MELD_MODEL_SPEC.maxTokensGpu,
    ms: 1,
    fake: true,
  };
}
