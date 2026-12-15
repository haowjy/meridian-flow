import { Tokenizer } from "@huggingface/tokenizers";
import { describe, expect, it } from "vitest";
import {
  canonicalizeForMeld,
  extractMeldHotspots,
  mapCanonicalSpanToRaw,
  reconstructUtf16Offsets,
} from "./meld-math";

/**
 * Builds a real `@huggingface/tokenizers` GPT-2 ByteLevel + NFC BPE tokenizer matching
 * `odeveloper/meld`'s pipeline (256 byte-level alphabet + common merges, including partial
 * multi-byte UTF-8 merges so tokens split across code points just like the full 50k vocab).
 */
function buildRealByteLevelTokenizer(): Tokenizer {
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
  const byteToChar = new Map<number, string>();
  for (let i = 0; i < bs.length; i++) {
    byteToChar.set(bs[i]!, String.fromCharCode(cs[i]!));
  }

  const vocab: Record<string, number> = {};
  let nextId = 0;
  for (let b = 0; b < 256; b++) {
    vocab[byteToChar.get(b)!] = nextId++;
  }

  const encoder = new TextEncoder();
  const toGpt2 = (str: string) =>
    Array.from(encoder.encode(str), (b) => byteToChar.get(b)!).join("");

  const merges: string[] = [];
  const addMerge = (a: string, b: string) => {
    const merged = a + b;
    if (!(merged in vocab)) {
      vocab[merged] = nextId++;
      merges.push(`${a} ${b}`);
    }
  };

  // Common ASCII word merges
  const space = byteToChar.get(0x20)!;
  addMerge("t", "h");
  addMerge("th", "e");
  addMerge(space, "the");
  addMerge("i", "n");
  addMerge("a", "n");
  addMerge("an", "d");
  addMerge(space, "and");
  addMerge("e", "r");
  addMerge("r", "e");
  addMerge("o", "n");
  addMerge("q", "u");
  addMerge("qu", "i");
  addMerge("qui", "e");
  addMerge("quie", "t");

  // Accent merge for "café" (complete multi-byte UTF-8) while leaving "Zoë" and "Œuvre" split across byte tokens
  const eAcuteBytes = Array.from(encoder.encode("é"), (b) => byteToChar.get(b)!);
  addMerge(eAcuteBytes[0]!, eAcuteBytes[1]!);

  // Partial 2-byte prefix merge for 4-byte emoji (0xF0 0x9F) so emoji tokens split mid-codepoint
  addMerge(byteToChar.get(0xf0)!, byteToChar.get(0x9f)!);

  // Verify helper is exercised
  expect(toGpt2("the")).toBe("the");

  const tokenizerJson = {
    version: "1.0",
    truncation: null,
    padding: null,
    added_tokens: [],
    normalizer: { type: "NFC" },
    pre_tokenizer: {
      type: "ByteLevel",
      add_prefix_space: false,
      trim_offsets: true,
      use_regex: true,
    },
    post_processor: null,
    decoder: {
      type: "ByteLevel",
      add_prefix_space: false,
      trim_offsets: true,
      use_regex: true,
    },
    model: {
      type: "BPE",
      dropout: null,
      unk_token: null,
      continuing_subword_prefix: null,
      end_of_word_suffix: null,
      fuse_unk: false,
      byte_fallback: false,
      vocab,
      merges,
    },
  };

  return new Tokenizer(tokenizerJson, {
    clean_up_tokenization_spaces: true,
    model_max_length: 8192,
  });
}

const tokenizer = buildRealByteLevelTokenizer();

describe("reconstructUtf16Offsets (real tokenizer)", () => {
  it("maps ASCII paragraphs with exact byte-to-UTF-16 coverage", () => {
    const text =
      "The quiet lanterns along the harbor flickered as the night ferry pulled away from the stone pier.";
    const enc = tokenizer.encode(text, { add_special_tokens: false });
    const offsets = reconstructUtf16Offsets(text, enc.tokens, false);

    expect(offsets).toHaveLength(enc.tokens.length);
    expect(offsets[0]?.[0]).toBe(0);
    expect(offsets[offsets.length - 1]?.[1]).toBe(text.length);

    // Monotonic non-decreasing starts and exact slicing of every word
    for (let i = 1; i < offsets.length; i++) {
      expect(offsets[i]?.[0]).toBeGreaterThanOrEqual(offsets[i - 1]?.[0]);
      expect(offsets[i]?.[1]).toBeGreaterThanOrEqual(offsets[i]?.[0]);
    }
    const rebuilt = offsets.map(([s, e]) => text.slice(s, e)).join("");
    expect(rebuilt).toBe(text);
  });

  it("handles accented Latin characters (Zoë, café, Œuvre) split across BPE byte tokens", () => {
    const text = "Zoë met her editor at the corner café to revise her Œuvre before autumn.";
    const enc = tokenizer.encode(text, { add_special_tokens: false });
    const offsets = reconstructUtf16Offsets(text, enc.tokens, false);

    expect(offsets).toHaveLength(enc.tokens.length);
    expect(offsets[0]?.[0]).toBe(0);
    expect(offsets[offsets.length - 1]?.[1]).toBe(text.length);

    for (const word of ["Zoë", "café", "Œuvre"]) {
      const idx = text.indexOf(word);
      const covering = offsets.filter(([s, e]) => s < idx + word.length && e > idx);
      expect(covering.length).toBeGreaterThan(0);
      expect(covering[0]?.[0]).toBeLessThanOrEqual(idx);
      expect(covering[covering.length - 1]?.[1]).toBeGreaterThanOrEqual(idx + word.length);
    }

    // Verify hotspots snap cleanly to whole accented words without splitting multi-byte chars
    const scores = new Float32Array(enc.tokens.length).fill(2.0);
    const hotspots = extractMeldHotspots(text, offsets, scores);
    expect(hotspots.length).toBeGreaterThan(0);
    for (const hs of hotspots) {
      expect(text.slice(hs.start, hs.end)).not.toContain("\uFFFD");
    }
  });

  it("handles ZWJ emoji sequences (👨‍👩‍👧‍👦) without surrogate splitting or drift", () => {
    const emoji = "👨‍👩‍👧‍👦";
    const text = `A family portrait ${emoji} sat on the mantle beside the brass clock.`;
    const enc = tokenizer.encode(text, { add_special_tokens: false });
    const offsets = reconstructUtf16Offsets(text, enc.tokens, false);

    expect(offsets).toHaveLength(enc.tokens.length);
    expect(offsets[0]?.[0]).toBe(0);
    expect(offsets[offsets.length - 1]?.[1]).toBe(text.length);

    // Every token offset must land on valid UTF-16 code-point boundaries (never mid-surrogate)
    for (const [s, e] of offsets) {
      if (s < text.length) {
        const code = text.charCodeAt(s);
        expect(code < 0xdc00 || code > 0xdfff).toBe(true);
      }
      if (e < text.length) {
        const code = text.charCodeAt(e);
        expect(code < 0xdc00 || code > 0xdfff).toBe(true);
      }
    }

    // Text after the ZWJ emoji must align at its exact UTF-16 index
    const tail = "clock.";
    const tailStart = text.indexOf(tail);
    const tailTokens = offsets.filter(([s]) => s >= tailStart);
    expect(tailTokens[0]?.[0]).toBe(tailStart);
    expect(tailTokens[tailTokens.length - 1]?.[1]).toBe(text.length);

    // Also verify canonicalizeForMeld -> canonToRaw round-trip when ZWJ (0x200D) is folded
    const { canonical, canonToRaw } = canonicalizeForMeld(text);
    const canonEnc = tokenizer.encode(canonical, { add_special_tokens: false });
    const canonOffsets = reconstructUtf16Offsets(canonical, canonEnc.tokens, false);
    expect(canonOffsets).toHaveLength(canonEnc.tokens.length);
    const clockInCanon = canonical.indexOf("clock");
    const [rawStart, rawEnd] = mapCanonicalSpanToRaw(
      clockInCanon,
      clockInCanon + 5,
      canonToRaw,
      text.length,
    );
    expect(text.slice(rawStart, rawEnd)).toBe("clock");
  });

  it("handles astral CJK ideographs (𠀀) with 4-byte UTF-8 and 2-unit UTF-16 pairs", () => {
    const astral = "𠀀";
    expect(astral.length).toBe(2);
    const text = `The old ledger recorded ${astral} next to the harbor seal and date.`;
    const enc = tokenizer.encode(text, { add_special_tokens: false });
    const offsets = reconstructUtf16Offsets(text, enc.tokens, false);

    expect(offsets).toHaveLength(enc.tokens.length);
    expect(offsets[0]?.[0]).toBe(0);
    expect(offsets[offsets.length - 1]?.[1]).toBe(text.length);

    const astralIdx = text.indexOf(astral);
    const astralTokens = offsets.filter(([s, e]) => s === astralIdx && e === astralIdx + 2);
    expect(astralTokens.length).toBeGreaterThan(0);

    const sealIdx = text.indexOf("harbor");
    const sealStartToken = offsets.find(([s]) => s === sealIdx);
    expect(sealStartToken).toBeDefined();
  });

  it("handles truncated paragraphs at 256 and 512 tokens", () => {
    const sentence =
      "Zoë walked past the café carrying her Œuvre and a sketch of 𠀀 while 👨‍👩‍👧‍👦 waved from the pier. ";
    const longParagraph = sentence.repeat(12).trim();
    const enc = tokenizer.encode(longParagraph, { add_special_tokens: false });
    expect(enc.tokens.length).toBeGreaterThan(512);

    for (const cap of [256, 512]) {
      const slicedTokens = enc.tokens.slice(0, cap);
      const offsets = reconstructUtf16Offsets(longParagraph, slicedTokens, true);
      expect(offsets).toHaveLength(cap);
      expect(offsets[0]?.[0]).toBe(0);

      const lastEnd = offsets[offsets.length - 1]?.[1];
      expect(lastEnd).toBeGreaterThan(0);
      expect(lastEnd).toBeLessThanOrEqual(longParagraph.length);

      // Must reject the same truncated slice if `truncated` flag is false
      expect(reconstructUtf16Offsets(longParagraph, slicedTokens, false)).toEqual([]);

      // Every reconstructed offset must respect surrogate boundaries
      for (const [s, e] of offsets) {
        if (s < longParagraph.length) {
          const c = longParagraph.charCodeAt(s);
          expect(c < 0xdc00 || c > 0xdfff).toBe(true);
        }
        if (e < longParagraph.length) {
          const c = longParagraph.charCodeAt(e);
          expect(c < 0xdc00 || c > 0xdfff).toBe(true);
        }
      }
    }
  });
});
