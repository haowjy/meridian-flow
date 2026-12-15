import { useLayoutEffect, useState } from "react";

import { type OverlayBox, overlayViewport } from "./manuscript-overlay";
import type { AnchorRect } from "./useAnchorRect";

const HINT_GAP_PX = 6;
const HINT_MARGIN_PX = 8;

/**
 * Where a hover card sits in the manuscript overlay: under its anchor, or above
 * it when there is no room below, clamped inside the visible pane.
 */
export function useHintPosition(
  hint: HTMLElement | null,
  rect: AnchorRect | null,
  overlay: HTMLElement | null,
): { left: number; top: number } | null {
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!hint || !rect || !overlay) {
      setPosition(null);
      return;
    }
    const compute = () => {
      const box = hint.getBoundingClientRect();
      const seen: OverlayBox = overlayViewport(overlay);
      const left = Math.max(
        seen.left + HINT_MARGIN_PX,
        Math.min(rect.left, seen.right - box.width - HINT_MARGIN_PX),
      );
      const below = rect.bottom + HINT_GAP_PX;
      const fitsBelow = below + box.height + HINT_MARGIN_PX <= seen.bottom;
      const above = rect.top - box.height - HINT_GAP_PX;
      const top = fitsBelow ? below : Math.max(seen.top + HINT_MARGIN_PX, above);
      setPosition((previous) =>
        previous && previous.left === left && previous.top === top ? previous : { left, top },
      );
    };
    compute();
    const observer = new ResizeObserver(compute);
    observer.observe(hint);
    return () => observer.disconnect();
  }, [hint, rect, overlay]);

  if (position) return position;
  return rect ? { left: rect.left, top: rect.bottom + HINT_GAP_PX } : null;
}
