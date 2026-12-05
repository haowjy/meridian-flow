import type { Editor } from "@tiptap/core";
import { type RefObject, useLayoutEffect, useState } from "react";

export const COMMENT_ANCHOR = 'a[data-link-kind="comment"][data-comment-id]';

export type CommentAnchorPosition = {
  id: string;
  top: number;
};

export function useCommentAnchors(
  editor: Editor,
  scrollRef: RefObject<HTMLDivElement | null>,
  hasCommentColumn: boolean,
) {
  const [geometry, setGeometry] = useState({
    containerWidth: 0,
    scrollLeft: 0,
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
      const seen = new Set<string>();
      const anchors: CommentAnchorPosition[] = [];
      for (const anchor of prose.querySelectorAll<HTMLElement>(COMMENT_ANCHOR)) {
        const id = anchor.dataset.commentId;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        anchors.push({ id, top: Math.max(0, anchor.getBoundingClientRect().top + y) });
      }
      const proseRight = prose.getBoundingClientRect().right + x - padRight;
      let gutterRight = proseRight;
      for (const control of prose.querySelectorAll(".meridian-review-pair")) {
        gutterRight = Math.max(gutterRight, control.getBoundingClientRect().right + x);
      }
      setGeometry({
        containerWidth: scroll.clientWidth,
        scrollLeft: scroll.scrollLeft,
        proseRight,
        gutterRight,
        anchors,
      });
    }

    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(scroll);
    resize.observe(prose);
    // A path-only link may gain its comment ID after the ProseMirror transaction.
    const links = new MutationObserver(schedule);
    links.observe(prose, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-comment-id", "data-link-kind"],
    });
    const transaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) schedule();
    };
    editor.on("transaction", transaction);
    // Re-measure when the comment column toggles even if the ProseMirror DOM did not mutate.
    void hasCommentColumn;
    measure();
    return () => {
      editor.off("transaction", transaction);
      resize.disconnect();
      links.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor, scrollRef, hasCommentColumn]);

  return geometry;
}
