import { blankDocument, newBlockId } from "@meridian/prosemirror-schema";
import { DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT, makeDiff } from "@sanity/diff-match-patch";
import type { Mark, Node as PMNode, Schema } from "prosemirror-model";

export type Tok =
  | { kind: "block"; key: string; node: PMNode }
  | { kind: "atom"; key: string; node: PMNode }
  | {
      kind: "text";
      key: string;
      ws: string;
      core: string;
      word: boolean;
      marks: readonly Mark[];
      wsMarks?: readonly Mark[];
    }
  | { kind: "inline"; key: string; node: PMNode };

export const isBlockTok = (t: Tok) => t.kind === "block" || t.kind === "atom";
export const isWordTok = (t: Tok) => t.kind === "text" && t.word;
export const coreKey = (t: Tok) => (t.kind === "text" ? `T${t.core}` : t.key);

const keyCache = new WeakMap<PMNode, string>();
const tokCache = new WeakMap<PMNode, Tok[]>();

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export function blockKey(node: PMNode): string {
  let key = keyCache.get(node);
  if (key === undefined) {
    key = stableJson(node.toJSON());
    keyCache.set(node, key);
  }
  return key;
}

const SPACELESS_SCRIPTS =
  "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}\\p{sc=Thai}\\p{sc=Lao}\\p{sc=Khmer}\\p{sc=Myanmar}";
export const SPACELESS = new RegExp(`[${SPACELESS_SCRIPTS}]`, "u");
const LETTER = `(?:(?![${SPACELESS_SCRIPTS}])[\\p{L}\\p{N}\\p{M}\\p{Pc}\\u200C\\u200D])`;
/**
 * Whitespace runs; words (a spaceless script's character with its marks, else letters, digits and
 * marks, joined across an apostrophe); then one character each, an emoji with its modifiers and
 * joined parts, a flag as its pair. Group ids hash these segments and the browser and the server
 * must compute the same ones, so no `Intl.Segmenter`: its splits follow the engine's ICU (Node
 * keeps `a.b` one word, Chrome splits it).
 */
const SEGMENT = new RegExp(
  `(\\s+)|([${SPACELESS_SCRIPTS}]\\p{M}*|${LETTER}+(?:['\u2019]${LETTER}+)*)|\\p{RI}\\p{RI}|[^](?:[\\p{M}\\p{Emoji_Modifier}\\u{E0020}-\\u{E007F}]|\\u200D[^\\s])*`,
  "gu",
);

export function segmentText(
  text: string,
): Array<{ segment: string; space: boolean; word: boolean }> {
  return Array.from(text.matchAll(SEGMENT), (m) => ({
    segment: m[0],
    space: m[1] !== undefined,
    word: m[2] !== undefined,
  }));
}
const marksKey = (marks: readonly Mark[]) =>
  marks.length ? stableJson(marks.map((m) => m.toJSON())) : "";
const sameMarks = (a: readonly Mark[], b: readonly Mark[]) =>
  a.length === b.length && a.every((m, i) => m.eq(b[i]));

export function tokenizeBlock(node: PMNode): Tok[] {
  const cached = tokCache.get(node);
  if (cached) return cached;
  const out: Tok[] = [];
  if (node.isTextblock) {
    out.push({
      kind: "block",
      key: `B${node.type.name}${stableJson(node.attrs)}${marksKey(node.marks)}`,
      node,
    });
    let carry = "";
    let carryMarks: readonly Mark[] = [];
    const flushCarry = () => {
      if (carry)
        out.push({
          kind: "text",
          key: `T${marksKey(carryMarks)}\u0001${carry}`,
          ws: "",
          core: carry,
          word: false,
          marks: carryMarks,
        });
      carry = "";
    };
    node.forEach((child) => {
      if (!child.isText) {
        flushCarry();
        out.push({ kind: "inline", key: `I${stableJson(child.toJSON())}`, node: child });
        return;
      }
      const marks = child.marks;
      const mk = marksKey(marks);
      for (const { segment, space, word } of segmentText(child.text ?? "")) {
        if (space) {
          if (carry && !sameMarks(carryMarks, marks)) flushCarry();
          if (!carry) carryMarks = marks;
          carry += segment;
          continue;
        }
        out.push({
          kind: "text",
          key: `T${mk}\u0001${segment}`,
          ws: carry,
          core: segment,
          word,
          marks,
          ...(carry && !sameMarks(carryMarks, marks) ? { wsMarks: carryMarks } : {}),
        });
        carry = "";
      }
    });
    flushCarry();
  } else out.push({ kind: "atom", key: `A${blockKey(node)}`, node });
  tokCache.set(node, out);
  return out;
}

export function shareBlockTokens(sides: readonly (readonly PMNode[])[]): void {
  const canonical = new Map<string, PMNode>();
  for (const blocks of sides)
    for (const block of blocks) {
      const key = blockKey(block);
      const existing = canonical.get(key);
      if (existing?.eq(block)) tokCache.set(block, tokenizeBlock(existing));
      else canonical.set(key, block);
    }
}

export interface Side {
  blocks: readonly PMNode[];
  toks: Tok[];
  starts: number[];
  blockOf: Int32Array;
}

const sideCache = new WeakMap<readonly PMNode[], Side>();
export function buildSide(blocks: readonly PMNode[]): Side {
  let side = sideCache.get(blocks);
  if (!side) {
    side = flatten(blocks);
    sideCache.set(blocks, side);
  }
  return side;
}

function flatten(blocks: readonly PMNode[]): Side {
  const toks: Tok[] = [];
  const starts: number[] = [];
  for (const b of blocks) {
    starts.push(toks.length);
    for (const t of tokenizeBlock(b)) toks.push(t);
  }
  starts.push(toks.length);
  const blockOf = new Int32Array(toks.length);
  for (let i = 0; i < blocks.length; i++) blockOf.fill(i, starts[i], starts[i + 1]);
  return { blocks, toks, starts, blockOf };
}

export interface ShapeRepairs {
  markDropped: number;
  inlineMovedOut: number;
  strayInlineWrapped: number;
}

export function buildBlocks(
  schema: Schema,
  toks: readonly Tok[],
  opts: { allowEmpty?: boolean } = {},
): { blocks: PMNode[]; shape: ShapeRepairs } {
  const blocks: PMNode[] = [];
  const shape: ShapeRepairs = { markDropped: 0, inlineMovedOut: 0, strayInlineWrapped: 0 };
  let cur: { shell: PMNode; inline: PMNode[] } | null = null;
  const flush = () => {
    if (!cur) return;
    const { shell, inline } = cur;
    cur = null;
    const type = shell.type;
    const fixed = inline.map((n) => (n.marks.length ? n.mark(type.allowedMarks(n.marks)) : n));
    if (fixed.some((n, i) => n !== inline[i])) shape.markDropped++;
    const allowed = fixed.filter((n) => type.contentMatch.matchType(n.type));
    const rejected = fixed.filter((n) => !type.contentMatch.matchType(n.type));
    blocks.push(type.create(shell.attrs, joinText(allowed), shell.marks));
    if (rejected.length) {
      shape.inlineMovedOut++;
      blocks.push(schema.nodes.paragraph.create({ id: newBlockId() }, joinText(rejected)));
    }
  };
  for (const t of toks) {
    if (t.kind === "block") {
      flush();
      cur = { shell: t.node, inline: [] };
    } else if (t.kind === "atom") {
      flush();
      blocks.push(t.node);
    } else {
      if (!cur) {
        cur = { shell: schema.nodes.paragraph.create({ id: newBlockId() }), inline: [] };
        shape.strayInlineWrapped++;
      }
      if (t.kind === "text") {
        if (t.wsMarks && t.ws) {
          cur.inline.push(schema.text(t.ws, t.wsMarks), schema.text(t.core, t.marks));
        } else {
          cur.inline.push(schema.text(t.ws + t.core, t.marks));
        }
      } else {
        cur.inline.push(t.node);
      }
    }
  }
  flush();
  if (!blocks.length && !opts.allowEmpty) blocks.push(...blankDocument(schema));
  return { blocks, shape };
}

function joinText(nodes: PMNode[]): PMNode[] {
  const out: PMNode[] = [];
  for (const n of nodes) {
    const prev = out.at(-1);
    if (prev?.isText && n.isText && prev.sameMarkup(n))
      out[out.length - 1] = prev.type.schema.text(`${prev.text}${n.text}`, prev.marks);
    else out.push(n);
  }
  return out;
}

// ---------- shared diff helpers ----------
// Text alone decides the diff: no deadline may cut it short, so its cost is bounded by input size alone.
// The library reads `timeout || 1` (0 becomes a one-second deadline) and treats a negative timeout as
// "never", so -1 is the only value that turns the deadline off.
const NO_DEADLINE = { checkLines: false, timeout: -1 };
const MAX_DIFF_KEYS = 4_000;
const MAX_DIFF_CHARS = 20_000;

const coarse = <T>(a: T, b: T, empty: (x: T) => boolean): Array<[number, T]> => [
  ...(empty(a) ? [] : [[DIFF_DELETE, a] as [number, T]]),
  ...(empty(b) ? [] : [[DIFF_INSERT, b] as [number, T]]),
];

/** The one diff-match-patch call: a character diff of two strings, with no wall-clock deadline. */
function textDiff(a: string, b: string): Array<[number, string]> {
  if (a.length + b.length > MAX_DIFF_CHARS) return coarse(a, b, (x) => !x);
  return makeDiff(a, b, NO_DEADLINE) as Array<[number, string]>;
}

/** Largest count of distinct keys one UTF-16 code per key can name (the surrogate block is skipped). */
const MAX_CODES = 0xffff - 0x800 - 1;

function encodeKeys(keys: readonly string[], codes: Map<string, string>): string | null {
  let s = "";
  for (const k of keys) {
    let c = codes.get(k);
    if (c === undefined) {
      if (codes.size >= MAX_CODES) return null;
      const index = codes.size + 1;
      c = String.fromCharCode(index < 0xd800 ? index : index + 0x800);
      codes.set(k, c);
    }
    s += c;
  }
  return s;
}

export function diffKeys(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;
  let hi = 0;
  while (hi < a.length - lo && hi < b.length - lo && a[a.length - 1 - hi] === b[b.length - 1 - hi])
    hi++;
  const ma = a.slice(lo, a.length - hi);
  const mb = b.slice(lo, b.length - hi);
  const out: Array<[number, number]> = [];
  const push = (op: number, n: number) => {
    if (n > 0) out.push([op, n]);
  };
  push(DIFF_EQUAL, lo);
  const codes = new Map<string, string>();
  const ea = ma.length + mb.length > MAX_DIFF_KEYS ? null : encodeKeys(ma, codes);
  const eb = ea === null ? null : encodeKeys(mb, codes);
  if (ea === null || eb === null) {
    push(DIFF_DELETE, ma.length);
    push(DIFF_INSERT, mb.length);
  } else for (const [op, text] of textDiff(ea, eb)) push(op, text.length);
  push(DIFF_EQUAL, hi);
  return out;
}

const splitWords = (text: string): string[] => segmentText(text).map((s) => s.segment);

const wordKeys = new WeakMap<PMNode, string[]>();
function blockWords(node: PMNode): string[] {
  let w = wordKeys.get(node);
  if (!w) {
    w = node.isTextblock
      ? tokenizeBlock(node).flatMap((t) => {
          if (t.kind === "text" && t.word) return [t.core];
          if (t.kind === "inline" && t.node.type.name === "reference") {
            const label = String(t.node.attrs.label ?? "");
            return segmentText(label).flatMap((s) => (s.word ? [s.segment] : []));
          }
          return [];
        })
      : [blockKey(node)];
    wordKeys.set(node, w);
  }
  return w;
}

const containedWords = new WeakMap<PMNode, string[]>();
export function contentWords(node: PMNode): string[] {
  if (node.isTextblock) return blockWords(node);
  let w = containedWords.get(node);
  if (!w) {
    w = [];
    node.forEach((child) => {
      w?.push(...contentWords(child));
    });
    containedWords.set(node, w);
  }
  return w;
}

const wordCounts = new WeakMap<PMNode, Map<string, number>>();
export function sharedBound(a: PMNode, b: PMNode): number {
  const get = (n: PMNode) => {
    let m = wordCounts.get(n);
    if (!m) {
      m = new Map();
      for (const w of contentWords(n)) m.set(w, (m.get(w) ?? 0) + 1);
      wordCounts.set(n, m);
    }
    return m;
  };
  const [x, y] = [get(a), get(b)];
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  let n = 0;
  for (const [w, c] of small) n += Math.min(c, big.get(w) ?? 0);
  return n;
}

export function similarity(a: PMNode, b: PMNode, inPlace = false, floor = 0): number {
  if (a.type !== b.type && !(a.isTextblock && b.isTextblock)) return 0;
  if (blockKey(a) === blockKey(b)) return 1;
  const x = contentWords(a);
  const y = contentWords(b);
  if (!x.length || !y.length) return 0;
  const denom = inPlace ? Math.min(x.length, y.length) : Math.max(x.length, y.length);
  const bound = sharedBound(a, b);
  if (bound === 0 || (floor > 0 && bound / denom < floor)) return 0;
  let common = 0;
  for (const [op, n] of diffKeys(x, y)) if (op === DIFF_EQUAL) common += n;
  return common / denom;
}

export interface WordPart {
  kind: "same" | "removed" | "added";
  text: string;
}

const PART_KIND = {
  [DIFF_EQUAL]: "same",
  [DIFF_DELETE]: "removed",
  [DIFF_INSERT]: "added",
} as const;

function coalesceWhitespaceBridges(parts: WordPart[]): WordPart[] {
  const out: WordPart[] = [];
  let i = 0;
  while (i < parts.length) {
    if (parts[i].kind === "same") {
      out.push(parts[i++]);
      continue;
    }
    let removed = "";
    let added = "";
    while (i < parts.length) {
      const part = parts[i];
      if (part.kind === "removed") {
        removed += part.text;
        i++;
      } else if (part.kind === "added") {
        added += part.text;
        i++;
      } else if (
        part.text.trim().length === 0 &&
        i + 1 < parts.length &&
        parts[i + 1].kind !== "same"
      ) {
        removed += part.text;
        added += part.text;
        i++;
      } else {
        break;
      }
    }
    if (removed) out.push({ kind: "removed", text: removed });
    if (added) out.push({ kind: "added", text: added });
  }
  return out;
}

export function wordEdits(a: string, b: string): WordPart[] {
  const wa = splitWords(a);
  const wb = splitWords(b);
  let i = 0;
  let j = 0;
  return diffKeys(wa, wb).map(([op, n]) => {
    const from = op === DIFF_INSERT ? wb : wa;
    const at = op === DIFF_INSERT ? j : i;
    if (op !== DIFF_INSERT) i += n;
    if (op !== DIFF_DELETE) j += n;
    return { kind: PART_KIND[op as keyof typeof PART_KIND], text: from.slice(at, at + n).join("") };
  });
}

// Display diff: the resolver lowers wordEdits instead, so an unchanged space between two
// edits keeps its CRDT identity.
export function wordDiff(a: string, b: string): WordPart[] {
  return coalesceWhitespaceBridges(wordEdits(a, b));
}
