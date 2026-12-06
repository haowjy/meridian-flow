import type { CommentStatus } from "@meridian/contracts/comments";
import { Fragment, type Mark, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { COMMENT_MARK_NAME } from "./comment-display";

export type CommentMarkRange = {
  from: number;
  length: number;
};

function commentIdOfMark(mark: Mark): string | null {
  if (mark.type.name !== COMMENT_MARK_NAME) return null;
  return typeof mark.attrs.id === "string" && mark.attrs.id.length > 0 ? mark.attrs.id : null;
}

export function commentIdsInDoc(doc: ProseMirrorNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((node) => {
    if (!node.isText || node.marks.length === 0) return;
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (id) ids.add(id);
    }
  });
  return ids;
}

export function commentRangesInDoc(doc: ProseMirrorNode): Map<string, CommentMarkRange> {
  const ranges = new Map<string, CommentMarkRange>();
  doc.descendants((node, pos) => {
    if (!node.isText || node.marks.length === 0) return;
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (!id) continue;
      const existing = ranges.get(id);
      if (existing) {
        existing.length += node.nodeSize;
      } else {
        ranges.set(id, { from: pos, length: node.nodeSize });
      }
    }
  });
  return ranges;
}

/**
 * Picks the innermost (shortest range in `doc`) open comment covering `pos`.
 * Computed from document mark ranges rather than DOM nesting, because
 * same-rank marks nest in Loro key/UUID order.
 */
export function innermostCommentAt(
  doc: ProseMirrorNode,
  pos: number,
  statuses: ReadonlyMap<string, CommentStatus>,
): string | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  const candidates = new Set<string>();
  for (const node of [$pos.nodeAfter, $pos.nodeBefore]) {
    if (!node?.isText || node.marks.length === 0) continue;
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (id && statuses.get(id) === "open") candidates.add(id);
    }
  }
  if (candidates.size === 0) return null;
  if (candidates.size === 1) {
    const [only] = candidates;
    return only ?? null;
  }

  const ranges = commentRangesInDoc(doc);
  let bestId: string | null = null;
  let bestRange: CommentMarkRange | null = null;
  for (const id of candidates) {
    const range = ranges.get(id);
    if (!range) continue;
    if (
      !bestRange ||
      range.length < bestRange.length ||
      (range.length === bestRange.length &&
        (range.from > bestRange.from || (range.from === bestRange.from && id < (bestId ?? ""))))
    ) {
      bestId = id;
      bestRange = range;
    }
  }
  return bestId;
}

/**
 * Comment IDs present inside `selection` that do not appear anywhere outside
 * `selection` in `doc` (the cut removes the comment's entire anchor).
 */
export function fullCutCommentIds(doc: ProseMirrorNode, selection: Selection): Set<string> {
  if (selection.empty) return new Set();
  const inside = new Set<string>();
  const outside = new Set<string>();
  const ranges = selection.ranges;
  doc.descendants((node, pos) => {
    if (!node.isText || node.marks.length === 0) return;
    const end = pos + node.nodeSize;
    let overlaps = false;
    let covered = false;
    for (const range of ranges) {
      const rFrom = range.$from.pos;
      const rTo = range.$to.pos;
      if (end > rFrom && pos < rTo) overlaps = true;
      if (pos >= rFrom && end <= rTo) covered = true;
    }
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (!id) continue;
      if (overlaps) inside.add(id);
      if (!covered) outside.add(id);
    }
  });
  for (const id of outside) inside.delete(id);
  return inside;
}

export function commentIdsInSlice(slice: Slice): Set<string> {
  const ids = new Set<string>();
  slice.content.descendants((node) => {
    if (!node.isText || node.marks.length === 0) return;
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (id) ids.add(id);
    }
  });
  return ids;
}

function stripCommentMarksFromNode(
  node: ProseMirrorNode,
  ids: ReadonlySet<string>,
): ProseMirrorNode {
  if (node.isText) {
    const filtered = node.marks.filter((mark) => {
      const id = commentIdOfMark(mark);
      return !id || !ids.has(id);
    });
    return filtered.length === node.marks.length ? node : node.mark(filtered);
  }
  if (node.childCount === 0) return node;
  let changed = false;
  const children: ProseMirrorNode[] = [];
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i);
    const next = stripCommentMarksFromNode(child, ids);
    if (next !== child) changed = true;
    children.push(next);
  }
  return changed ? node.copy(Fragment.fromArray(children)) : node;
}

export function stripCommentMarksFromSlice(slice: Slice, ids: ReadonlySet<string>): Slice {
  if (ids.size === 0) return slice;
  let changed = false;
  const children: ProseMirrorNode[] = [];
  for (let i = 0; i < slice.content.childCount; i++) {
    const child = slice.content.child(i);
    const next = stripCommentMarksFromNode(child, ids);
    if (next !== child) changed = true;
    children.push(next);
  }
  return changed ? new Slice(Fragment.fromArray(children), slice.openStart, slice.openEnd) : slice;
}

export function removeCommentMarksInDoc(view: EditorView, ids: ReadonlySet<string>): void {
  if (ids.size === 0 || view.isDestroyed) return;
  const { doc } = view.state;
  const tr = view.state.tr;
  let changed = false;
  doc.descendants((node, pos) => {
    if (!node.isText || node.marks.length === 0) return;
    for (const mark of node.marks) {
      const id = commentIdOfMark(mark);
      if (id && ids.has(id)) {
        tr.removeMark(pos, pos + node.nodeSize, mark);
        changed = true;
      }
    }
  });
  if (changed) view.dispatch(tr.setMeta("addToHistory", false));
}
