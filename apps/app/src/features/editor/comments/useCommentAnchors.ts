import type { Editor } from "@tiptap/core";
import { type RefObject, useLayoutEffect, useState } from "react";

export const COMMENT_ANCHOR = 'a[data-link-kind="comment"][data-comment-id]';

type Paragraph = {
  key: string;
  top: number;
  anchors: { id: string; top: number }[];
};

export function useCommentAnchors(editor: Editor, scrollRef: RefObject<HTMLDivElement | null>) {
  const [geometry, setGeometry] = useState({
    containerWidth: 0,
    proseRight: 0,
    gutterRight: 0,
    paragraphs: [] as Paragraph[],
  });

  useLayoutEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || editor.isDestroyed) return;
    const prose = editor.view.dom;
    let frame = 0;

    function measure() {
      if (!scroll || editor.isDestroyed) return;
      const { left, top } = scroll.getBoundingClientRect();
      const y = scroll.scrollTop - top;
      const padRight = Number.parseFloat(getComputedStyle(prose).paddingRight) || 0;
      const paragraphs = new Map<Element, Paragraph>();
      for (const anchor of prose.querySelectorAll<HTMLElement>(COMMENT_ANCHOR)) {
        const id = anchor.dataset.commentId;
        if (!id) continue;
        const block = anchor.closest("[data-block-id]") ?? anchor;
        let paragraph = paragraphs.get(block);
        if (!paragraph) {
          paragraph = {
            key: block.getAttribute("data-block-id") ?? `anchor-${paragraphs.size}`,
            top: Math.max(0, block.getBoundingClientRect().top + y),
            anchors: [],
          };
          paragraphs.set(block, paragraph);
        }
        if (!paragraph.anchors.some((entry) => entry.id === id)) {
          paragraph.anchors.push({ id, top: Math.max(0, anchor.getBoundingClientRect().top + y) });
        }
      }
      const proseRight = prose.getBoundingClientRect().right - left - padRight;
      let gutterRight = proseRight;
      for (const control of prose.querySelectorAll(".meridian-review-pair")) {
        gutterRight = Math.max(gutterRight, control.getBoundingClientRect().right - left);
      }
      setGeometry({
        containerWidth: scroll.clientWidth,
        proseRight,
        gutterRight,
        paragraphs: [...paragraphs.values()],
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
    measure();
    return () => {
      editor.off("transaction", transaction);
      resize.disconnect();
      links.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [editor, scrollRef]);

  return geometry;
}
