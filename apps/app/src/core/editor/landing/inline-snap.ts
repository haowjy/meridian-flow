import { Fragment, type Mark, type Node as PMNode, Slice } from "@tiptap/pm/model";

import { chipLinkTarget } from "../links/link-chip";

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

function chipLink(node: PMNode): Mark | null {
  return (
    node.marks.find((mark) => mark.type.name === "link" && chipLinkTarget(mark.attrs.href)) ?? null
  );
}

export function snapOutOfUnits(doc: PMNode, pos: number): number {
  const run = runAround(
    doc,
    pos,
    (node) => {
      const code = codeMark(node);
      const chip = chipLink(node);
      return code || chip ? { code, chip } : null;
    },
    // Overlapping spans form one unit; touching spans keep a valid edge between them.
    (before, after) =>
      (before.code !== null && after.code !== null && before.code.eq(after.code)) ||
      (before.chip !== null && after.chip !== null && before.chip.eq(after.chip)),
  );
  return run ? nearerEdge(pos, run) : pos;
}

export function inlineLanding(
  doc: PMNode,
  pos: number,
  slice: Slice,
): { pos: number; slice: Slice } {
  const chip = chipAround(doc, pos);
  if (carriesUnit(slice.content, chip)) return { pos: snapOutOfUnits(doc, pos), slice };
  if (!chip) return { pos, slice };
  return { pos, slice: new Slice(withMark(slice.content, chip), slice.openStart, slice.openEnd) };
}

function chipAround(doc: PMNode, pos: number): Mark | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock || !$pos.nodeBefore || !$pos.nodeAfter) return null;
  const before = chipLink($pos.nodeBefore);
  const after = chipLink($pos.nodeAfter);
  return before && after && before.eq(after) ? before : null;
}

function isOtherChip(link: Mark | null, around: Mark | null): boolean {
  return link !== null && !(around !== null && link.attrs.href === around.attrs.href);
}

function withMark(content: Fragment, mark: Mark): Fragment {
  const nodes: PMNode[] = [];
  content.forEach((node) => {
    if (node.isText) nodes.push(node.mark(mark.addToSet(node.marks)));
    else nodes.push(node.copy(withMark(node.content, mark)));
  });
  return Fragment.fromArray(nodes);
}

function carriesUnit(content: Fragment, around: Mark | null): boolean {
  let found = false;
  content.descendants((node) => {
    if (found) return false;
    found =
      (node.isInline && !node.isText && !node.type.spec.linebreakReplacement) ||
      (node.isText && isOtherChip(chipLink(node), around));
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

function isWordCharacter(character: string): boolean {
  return /[\p{L}\p{M}\p{N}_]/u.test(character);
}

export function snapToWordEdge(doc: PMNode, pos: number): number {
  const run = runAround(
    doc,
    pos,
    (node) => (node.isText && !chipLink(node) && !codeMark(node) ? true : null),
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
