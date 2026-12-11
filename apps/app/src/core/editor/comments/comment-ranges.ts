import type { CommentStatus } from "@meridian/contracts/comments";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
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
    if (!node.isInline || node.marks.length === 0) return;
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
    if (!node.isInline || node.marks.length === 0) return;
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
    if (!node?.isInline || node.marks.length === 0) continue;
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
