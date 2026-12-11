import {
  Fragment,
  type Mark,
  type Node as PMNode,
  type ResolvedPos,
  type Slice,
} from "@tiptap/pm/model";
import { type Selection, TextSelection } from "@tiptap/pm/state";

import type { Geometry, Point } from "./point-landing";

type Run = { start: number; end: number };

function runAround<Key>(
  doc: PMNode,
  pos: number,
  keyOf: (node: PMNode) => Key | null,
  joins: (previous: Key, current: Key) => boolean,
): Run | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const at = $pos.parentOffset;
  const base = pos - at;
  let start = 0;
  let end = 0;
  let previous: Key | null = null;
  for (let index = 0; index < $pos.parent.childCount; index++) {
    const node = $pos.parent.child(index);
    const key = keyOf(node);
    if (key === null || previous === null || !joins(previous, key)) {
      if (previous !== null && at > start && at < end)
        return { start: base + start, end: base + end };
      if (end >= at) return null;
      start = end;
    }
    end += node.nodeSize;
    previous = key;
  }
  return previous !== null && at > start && at < end
    ? { start: base + start, end: base + end }
    : null;
}

function nearerEdge(pos: number, { start, end }: Run): number {
  return pos - start <= end - pos ? start : end;
}

function codeMark(node: PMNode): Mark | null {
  return node.marks.find((mark) => mark.type.name === "code") ?? null;
}

export function snapOutOfUnits(doc: PMNode, pos: number): number {
  const run = runAround(
    doc,
    pos,
    (node) => codeMark(node),
    // Overlapping spans form one unit; touching spans keep a valid edge between them.
    (before, after) => before.eq(after),
  );
  return run ? nearerEdge(pos, run) : pos;
}

export function inlineLanding(
  doc: PMNode,
  pos: number,
  slice: Slice,
): { pos: number; slice: Slice } {
  if (carriesUnit(slice.content)) return { pos: snapOutOfUnits(doc, pos), slice };
  return { pos, slice };
}

function carriesUnit(content: Fragment): boolean {
  let found = false;
  content.descendants((node) => {
    if (found) return false;
    found = node.isInline && !node.isText && !node.type.spec.linebreakReplacement;
    return !found;
  });
  return found;
}

export function snapOutOfAtom(
  doc: PMNode,
  pos: number,
  point: Point,
  rectOf: Geometry["rectOf"],
): number {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return pos;
  const candidates = [
    { node: $pos.nodeAfter, start: pos },
    { node: $pos.nodeBefore, start: pos - ($pos.nodeBefore?.nodeSize ?? 0) },
  ];
  for (const { node, start } of candidates) {
    if (!node?.isInline || !node.isAtom || node.isText) continue;
    const box = rectOf(start);
    if (point.x < box.left || point.x > box.right || point.y < box.top || point.y > box.bottom)
      continue;
    return point.x <= (box.left + box.right) / 2 ? start : start + node.nodeSize;
  }
  return pos;
}

// Chinese and Japanese write without spaces between words. Each of their
// characters is a word of its own: nothing snaps across them and a pill beside
// one gets no space.
const UNSPACED_SCRIPT = "\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}";
const UNSPACED = new RegExp(`[${UNSPACED_SCRIPT}]`, "u");

function isWordCharacter(character: string): boolean {
  return /[\p{L}\p{M}\p{N}_]/u.test(character) && !UNSPACED.test(character);
}

function snapToWordEdge(doc: PMNode, pos: number): number {
  const run = runAround(
    doc,
    pos,
    (node) => (node.isText && !codeMark(node) ? true : null),
    () => true,
  );
  if (!run) return pos;
  const { start, end } = run;
  // Positions count UTF-16 units: read a surrogate half with its partner so a
  // letter outside the Basic Multilingual Plane tests as one character.
  const at = (index: number) => {
    const unit = doc.textBetween(index, index + 1, "\0", "\0");
    if (/[\uD800-\uDBFF]/u.test(unit) && index + 1 < end) {
      return unit + doc.textBetween(index + 1, index + 2, "\0", "\0");
    }
    if (/[\uDC00-\uDFFF]/u.test(unit) && index > start) {
      return doc.textBetween(index - 1, index, "\0", "\0") + unit;
    }
    return unit;
  };
  const inWord = (index: number) =>
    isWordCharacter(at(index)) ||
    (index > start &&
      index + 1 < end &&
      /['’\-‐‑]/u.test(at(index)) &&
      isWordCharacter(at(index - 1)) &&
      isWordCharacter(at(index + 1)));
  if (!inWord(pos - 1) || !inWord(pos)) return pos;
  let before = pos;
  let after = pos;
  while (before > start && inWord(before - 1)) before -= 1;
  while (after < end && inWord(after)) after += 1;
  return pos - before <= after - pos ? before : after;
}

/**
 * What a drag carries as whole words, to be placed with word spacing: one pill,
 * however it was selected, or a selection inside one paragraph that splits no
 * word, without its outer spaces. A whole paragraph is a block move, and code
 * keeps its exact characters; anything else lands exactly as dropped.
 */
export function wordUnit(slice: Slice, selection: Selection | null): Fragment | null {
  const pill = loneInlineAtom(slice);
  if (pill) return Fragment.from(pill);
  if (!(selection instanceof TextSelection) || selection.empty) return null;
  const { $from, $to } = selection;
  const block = $from.parent;
  if (
    !$from.sameParent($to) ||
    !block.isTextblock ||
    block.type.spec.code ||
    ($from.parentOffset === 0 && $to.parentOffset === block.content.size)
  ) {
    return null;
  }
  const { doc } = $from;
  let code = false;
  doc.nodesBetween($from.pos, $to.pos, (node) => {
    if (codeMark(node)) code = true;
  });
  if (code) return null;
  if (snapToWordEdge(doc, $from.pos) !== $from.pos || snapToWordEdge(doc, $to.pos) !== $to.pos) {
    return null;
  }
  let from = $from.pos;
  let to = $to.pos;
  const space = (pos: number) => /\s/u.test(doc.textBetween(pos, pos + 1, "\0", "\0"));
  while (from < to && space(from)) from++;
  while (to > from && space(to - 1)) to--;
  return to > from ? doc.slice(from, to).content : null;
}

function isInlinePill(node: PMNode | null | undefined): boolean {
  return Boolean(
    node?.isInline && node.isAtom && !node.isText && !node.type.spec.linebreakReplacement,
  );
}

export function loneInlineAtom(slice: Slice | null | undefined): PMNode | null {
  if (slice?.content.childCount !== 1) return null;
  const first = slice.content.firstChild;
  if (first && isInlinePill(first)) return slice.openStart === 0 ? first : null;
  if (
    slice.openStart > 0 &&
    slice.openEnd > 0 &&
    first?.isTextblock &&
    first.childCount === 1 &&
    first.firstChild &&
    isInlinePill(first.firstChild)
  ) {
    return first.firstChild;
  }
  return null;
}

export function loneReference(slice: Slice | null | undefined): PMNode | null {
  const pill = loneInlineAtom(slice);
  return pill?.type.name === "reference" ? pill : null;
}

// Whole words and pills sit in prose the way Word's and the Mac's smart cut
// and paste place a word: a space against a word, another pill, or the punctuation that ends a phrase, and
// none inside brackets or quotes or before the punctuation that follows it.
// A straight quote closes after a word or end punctuation and opens before a word.
// Chinese and Japanese, quoted or not, get no space. The text is read across marks, and
// another pill reads as U+FFFC, so it counts as a word.
const SPACE_BEFORE = /[\p{L}\p{M}\p{N}_\uFFFC.,;:!?)\]}”’]["']?$/u;
const SPACE_AFTER = /^(?:[\p{L}\p{M}\p{N}_\uFFFC([{“‘]|["'][\p{L}\p{N}_\uFFFC])/u;
const UNSPACED_BEFORE = new RegExp(`[${UNSPACED_SCRIPT}]\\p{M}*["'”’]?$`, "u");
const UNSPACED_AFTER = new RegExp(`^["'“‘]?[${UNSPACED_SCRIPT}]`, "u");
const REACH = 4;

function textAround($pos: ResolvedPos, side: "before" | "after"): string {
  const { parent, parentOffset } = $pos;
  const [from, to] =
    side === "before"
      ? [Math.max(0, parentOffset - REACH), parentOffset]
      : [parentOffset, Math.min(parent.content.size, parentOffset + REACH)];
  return parent.textBetween(from, to, undefined, (leaf) =>
    leaf.type.spec.linebreakReplacement ? "\n" : "\uFFFC",
  );
}

export function wordNeedsSpaceBefore($pos: ResolvedPos): boolean {
  const text = textAround($pos, "before");
  return SPACE_BEFORE.test(text) && !UNSPACED_BEFORE.test(text);
}

export function wordNeedsSpaceAfter($pos: ResolvedPos): boolean {
  const text = textAround($pos, "after");
  return SPACE_AFTER.test(text) && !UNSPACED_AFTER.test(text);
}

export function wordLanding(doc: PMNode, pos: number): number {
  return snapToWordEdge(doc, snapOutOfUnits(doc, pos));
}
