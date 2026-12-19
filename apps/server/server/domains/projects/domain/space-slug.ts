import anyAscii from "any-ascii";

const MAX_BASE = 40;
// Scripts any-ascii writes one syllable per character for: each becomes its own word
// (`灰烬谷` → `hui-jin-gu`), where any-ascii alone would run them together (`HuiJinGu`).
const SYLLABIC = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const UUID_SHAPED = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The slug a title makes before any suffix: lowercase `a-z`, `0-9` and single inner hyphens. */
export function spaceSlugBase(title: string): string {
  let ascii = "";
  for (const char of title.normalize("NFKC")) {
    ascii += SYLLABIC.test(char) ? ` ${anyAscii(char)} ` : anyAscii(char);
  }
  const words = ascii
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cut(words) || "space";
}

function cut(slug: string): string {
  if (slug.length <= MAX_BASE || slug[MAX_BASE] === "-") return slug.slice(0, MAX_BASE);
  const head = slug.slice(0, MAX_BASE);
  const lastHyphen = head.lastIndexOf("-");
  return lastHyphen > 0 ? head.slice(0, lastHyphen) : head;
}

/** The first suffix a base may take: `new` (the `/spaces/new` route) and UUID-shaped bases start at 2. */
export function firstSpaceSlugSuffix(base: string): number {
  return base === "new" || UUID_SHAPED.test(base) ? 2 : 1;
}

export function spaceSlug(base: string, suffix: number): string {
  return suffix === 1 ? base : `${base}-${suffix}`;
}
