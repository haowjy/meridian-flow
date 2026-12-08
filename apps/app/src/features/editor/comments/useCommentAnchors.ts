import type { Editor } from "@tiptap/core";
import { type RefObject, useLayoutEffect, useState } from "react";
import { commentRangesInDoc } from "@/core/editor/comments";
import type { CommentMarginState } from "../editor-column";

export const COMMENT_ANCHOR = 'span[data-comment-id][data-comment-state="open"]';

export type CommentAnchorPosition = {
  id: string;
  top: number;
  startX: number;
  endY: number;
};

export function useCommentAnchors(
  editor: Editor,
  scrollRef: RefObject<HTMLDivElement | null>,
  marginState: CommentMarginState,
) {
  const [geometry, setGeometry] = useState({
    containerWidth: 0,
    proseRight: 0,
    gutterRight: 0,
    anchors: [] as CommentAnchorPosition[],
  });

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || editor.isDestroyed) return;
    const prose = editor.view.dom;
    let frame = 0;

    function measure() {
      if (!scroll || editor.isDestroyed) return;
      const { left, top } = scroll.getBoundingClientRect();
      const x = scroll.scrollLeft - left - scroll.clientLeft;
      const y = scroll.scrollTop - top - scroll.clientTop;
      const padRight = Number.parseFloat(getComputedStyle(prose).paddingRight) || 0;
      const ranges = commentRangesInDoc(editor.state.doc);
      const seen = new Set<string>();
      const anchors: CommentAnchorPosition[] = [];
      for (const anchor of prose.querySelectorAll<HTMLElement>(COMMENT_ANCHOR)) {
        const id = anchor.dataset.commentId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const firstRect =
          Array.from(anchor.getClientRects()).find((r) => r.width > 0 && r.height > 0) ??
          anchor.getBoundingClientRect();
        anchors.push({
          id,
          top: Math.max(0, firstRect.top + y),
          startX: Math.round(firstRect.left + x),
          endY: Math.round(firstRect.bottom + y),
        });
      }
      // Order by where each range starts in the document, then by length (shortest first).
      anchors.sort((leftAnchor, rightAnchor) => {
        const leftRange = ranges.get(leftAnchor.id);
        const rightRange = ranges.get(rightAnchor.id);
        if (leftRange && rightRange) {
          return (
            leftRange.from - rightRange.from ||
            leftRange.length - rightRange.length ||
            leftAnchor.id.localeCompare(rightAnchor.id)
          );
        }
        return leftAnchor.top - rightAnchor.top || leftAnchor.id.localeCompare(rightAnchor.id);
      });
      const proseRight = prose.getBoundingClientRect().right + x - padRight;
      let gutterRight = proseRight;
      for (const control of prose.querySelectorAll(".meridian-review-pair")) {
        gutterRight = Math.max(gutterRight, control.getBoundingClientRect().right + x);
      }
      const containerWidth = scroll.clientWidth;
      setGeometry((prev) =>
        sameGeometry(prev, containerWidth, proseRight, gutterRight, anchors)
          ? prev
          : { containerWidth, proseRight, gutterRight, anchors },
      );
    }

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll);
    resize.observe(prose);
    // Painted state arrives asynchronously after comment statuses load.
    const marks = new MutationObserver(schedule);
    marks.observe(prose, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-comment-id", "data-comment-state"],
    });
    const transaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) schedule();
    };
    editor.on("transaction", transaction);
    // Re-measure when the margin folds or unfolds even if the ProseMirror DOM did not mutate.
    void marginState;
    measure();
    return () => {
      editor.off("transaction", transaction);
      resize.disconnect();
      marks.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor, scrollRef, marginState]);

  return geometry;
}

function sameGeometry(
  prev: {
    containerWidth: number;
    proseRight: number;
    gutterRight: number;
    anchors: CommentAnchorPosition[];
  },
  containerWidth: number,
  proseRight: number,
  gutterRight: number,
  anchors: CommentAnchorPosition[],
): boolean {
  if (
    prev.containerWidth !== containerWidth ||
    prev.proseRight !== proseRight ||
    prev.gutterRight !== gutterRight ||
    prev.anchors.length !== anchors.length
  ) {
    return false;
  }
  for (let i = 0; i < anchors.length; i++) {
    if (
      prev.anchors[i]?.id !== anchors[i]?.id ||
      prev.anchors[i]?.top !== anchors[i]?.top ||
      prev.anchors[i]?.startX !== anchors[i]?.startX ||
      prev.anchors[i]?.endY !== anchors[i]?.endY
    ) {
      return false;
    }
  }
  return true;
}
