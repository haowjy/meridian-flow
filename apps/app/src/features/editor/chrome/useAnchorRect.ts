import type { Editor } from "@tiptap/core";
import { useLayoutEffect, useState } from "react";

import { watchManuscriptLayout } from "@/core/editor/chrome";

import { manuscriptOverlay, type OverlayBox, overlayRect } from "./manuscript-overlay";

export type AnchorRect = OverlayBox;

/**
 * `anchor` as a selector inside the editor is looked up again on every
 * measure, for an anchor a decoration redraw replaces while it is shown.
 */
export function useAnchorRect(
  editor: Editor | null,
  anchor: HTMLElement | string | null,
): AnchorRect | null {
  const [rect, setRect] = useState<AnchorRect | null>(null);

  useLayoutEffect(() => {
    if (!anchor) {
      setRect(null);
      return;
    }

    const measure = () => {
      const overlay = manuscriptOverlay(editor);
      const element =
        typeof anchor === "string"
          ? editor && !editor.isDestroyed
            ? editor.view.dom.querySelector(anchor)
            : null
          : anchor;
      const box = overlay && element && overlayRect(overlay, element);
      setRect((previous) => {
        if (!box) return null;
        return previous && sameRect(previous, box) ? previous : box;
      });
    };

    measure();
    return watchManuscriptLayout(editor, typeof anchor === "string" ? [] : [anchor], measure);
  }, [anchor, editor]);

  return rect;
}

function sameRect(rect: AnchorRect, box: AnchorRect): boolean {
  return (
    rect.top === box.top &&
    rect.right === box.right &&
    rect.bottom === box.bottom &&
    rect.left === box.left
  );
}
