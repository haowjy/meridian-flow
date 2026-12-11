import type { Fragment, Mark, Node as PMNode, ResolvedPos, Slice } from "@tiptap/pm/model";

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

// Chinese and Japanese write without spaces between words: each character
// stands alone, so nothing snaps across them and no space is added beside them.
const unspaced = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]\p{M}*$/u;

function isWordCharacter(character: string): boolean {
  return /[\p{L}\p{M}\p{N}_]/u.test(character) && !unspaced.test(character);
}

export function snapToWordEdge(doc: PMNode, pos: number): number {
  const run = runAround(
    doc,
    pos,
    (node) => (node.isText && !codeMark(node) ? true : null),
    () => true,
  );
  if (!run) return pos;
  const { start, end } = run;
  const at = (index: number) => doc.textBetween(index, index + 1, "\0", "\0");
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
 * The one pill dragged, whether pressed (a bare node) or swept as text (a
 * textblock opened around it). A closed block holding only a pill is a
 * paragraph move, not a pill.
 */
export function loneReference(slice: Slice | null | undefined): PMNode | null {
  if (slice?.content.childCount !== 1) return null;
  const first = slice.content.firstChild;
  if (first?.type.name === "reference") return slice.openStart === 0 ? first : null;
  if (
    slice.openStart > 0 &&
    slice.openEnd > 0 &&
    first?.isTextblock &&
    first.childCount === 1 &&
    first.firstChild?.type.name === "reference"
  ) {
    return first.firstChild;
  }
  return null;
}

// A pill sits in prose the way Google Docs places a dragged word: a space
// against a word, another pill, or the punctuation that ends a phrase, and
// none inside brackets or quotes or before the punctuation that follows it.
// A straight quote closes after text and opens before it.
function wordLike(
  node: PMNode | null | undefined,
  pattern: RegExp,
  edge: (text: string) => string,
): boolean {
  if (!node) return false;
  if (!node.isText) return node.isInline && node.isLeaf && !node.type.spec.linebreakReplacement;
  const text = node.text ?? "";
  return pattern.test(text) && !unspaced.test(edge(text));
}

export function pillNeedsSpaceBefore($pos: ResolvedPos): boolean {
  return wordLike($pos.nodeBefore, /(?:[\p{L}\p{M}\p{N}_.,;:!?)\]}”’]|\S["'])$/u, (text) =>
    text.replace(/["']$/u, ""),
  );
}

export function pillNeedsSpaceAfter($pos: ResolvedPos): boolean {
  return wordLike(
    $pos.nodeAfter,
    /^(?:[\p{L}\p{M}\p{N}_([{“‘]|["']\S)/u,
    (text) => /^["']?.\p{M}*/u.exec(text)?.[0] ?? "",
  );
}

export function pillLanding(doc: PMNode, pos: number): number {
  return snapToWordEdge(doc, snapOutOfUnits(doc, pos));
}
