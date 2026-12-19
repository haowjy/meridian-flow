import anyAscii from "any-ascii";

// Scripts any-ascii writes one syllable per character for: each becomes its own word
// (`灰烬谷` → `hui-jin-gu`), where any-ascii alone would run them together (`HuiJinGu`).
const SYLLABIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

export interface SlugifyOptions {
  maxLength?: number;
  fallback?: string;
}

/**
 * Lowercase ASCII slug (`a-z`, `0-9`, single inner hyphens) from any Unicode text: NFKC, then
 * `any-ascii` transliteration with syllabic spacing for CJK/kana/Hangul. Cuts to `maxLength` at
 * the last hyphen within it (or hard when one word is longer), returning `fallback` when empty.
 */
export function slugify(text: string, options?: SlugifyOptions): string {
  let ascii = "";
  for (const char of text.normalize("NFKC")) {
    ascii += SYLLABIC.test(char) ? ` ${anyAscii(char)} ` : anyAscii(char);
  }
  const words = ascii
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const cut = options?.maxLength ? cutToLength(words, options.maxLength) : words;
  return cut || (options?.fallback ?? "");
}

function cutToLength(slug: string, maxLength: number): string {
  if (slug.length <= maxLength || slug[maxLength] === "-") return slug.slice(0, maxLength);
  const head = slug.slice(0, maxLength);
  const lastHyphen = head.lastIndexOf("-");
  return lastHyphen > 0 ? head.slice(0, lastHyphen) : head;
}
