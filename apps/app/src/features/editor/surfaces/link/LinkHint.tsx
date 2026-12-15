import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  type LinkHint as LinkHintTarget,
  type LinkRange,
  linkTargetHref,
} from "@/core/editor/links";
import { linkAtElement } from "@/core/editor/links/editor";
import {
  type AnchorRect,
  manuscriptOverlay,
  type OverlayBox,
  overlayViewport,
  useAnchorRect,
  useChromeSuppressed,
  useFadeHold,
} from "@/features/editor/chrome";

import { LinkPreviewCard } from "./LinkPreviewCard";
import { useLinkResolution } from "./useLinkResolution";
import { useLinkSurface } from "./useLinkSurface";

const HINT_GAP_PX = 6;
const HINT_MARGIN_PX = 8;
const HOVER_CLOSE_DELAY_MS = 150;

export function LinkHint({
  editor,
  hint,
  dismissSeq = 0,
}: {
  editor: Editor;
  hint: LinkHintTarget | null;
  dismissSeq?: number;
}) {
  const surface = useLinkSurface(editor);
  const suppressed = useChromeSuppressed(editor);
  const [heldHint, setHeldHint] = useState<LinkHintTarget | null>(hint);
  const pointerInCardRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const latestHintRef = useRef(hint);
  latestHintRef.current = hint;

  const cancelClose = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    cancelClose();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      if (!pointerInCardRef.current && !latestHintRef.current) {
        setHeldHint(null);
      }
    }, HOVER_CLOSE_DELAY_MS);
  }, [cancelClose]);

  const lastDismissSeqRef = useRef(dismissSeq);
  useEffect(() => {
    if (dismissSeq !== lastDismissSeqRef.current) {
      lastDismissSeqRef.current = dismissSeq;
      cancelClose();
      pointerInCardRef.current = false;
      setHeldHint(null);
      return;
    }
    if (suppressed) {
      cancelClose();
      pointerInCardRef.current = false;
      setHeldHint(null);
      return;
    }
    if (hint) {
      cancelClose();
      setHeldHint(hint);
      return;
    }
    if (!pointerInCardRef.current) {
      scheduleClose();
    }
  }, [hint, dismissSeq, suppressed, cancelClose, scheduleClose]);

  useEffect(() => cancelClose, [cancelClose]);

  const activeHint = suppressed ? null : heldHint;
  const shown = useFadeHold(activeHint);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const rect = useAnchorRect(editor, shown?.element ?? null);
  const overlay = manuscriptOverlay(editor);
  const position = useHintPosition(element, rect, overlay);
  const visible = Boolean(activeHint) && !suppressed;
  const href = shown ? linkTargetHref(shown.target) : null;
  const resolution = useLinkResolution(editor, href ? { ref: shown?.ref ?? null, href } : null);

  const range = useMemo<LinkRange | null>(() => {
    if (!shown || editor.isDestroyed) return null;
    try {
      const found = linkAtElement(editor.view, shown.element);
      return found ? { from: found.from, to: found.to } : null;
    } catch {
      return null;
    }
  }, [editor, shown]);

  const handleClose = useCallback(() => {
    cancelClose();
    pointerInCardRef.current = false;
    setHeldHint(null);
    surface?.dismissHint();
  }, [cancelClose, surface]);

  const pinned = Boolean(activeHint?.pinned);
  useEffect(() => {
    if (!pinned || typeof document === "undefined") return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (element?.contains(target) || activeHint?.element.contains(target)) return;
      handleClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") handleClose();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pinned, element, activeHint, handleClose]);

  if (!shown || !href || !rect || !overlay || typeof document === "undefined") return null;

  return createPortal(
    <LinkPreviewCard
      cardRef={setElement}
      editor={editor}
      target={shown.target}
      refValue={shown.ref}
      resolution={resolution}
      range={range}
      visible={visible}
      style={position ?? { left: rect.left, top: rect.bottom + HINT_GAP_PX }}
      onPointerEnter={() => {
        pointerInCardRef.current = true;
        cancelClose();
      }}
      onPointerLeave={() => {
        pointerInCardRef.current = false;
        if (!latestHintRef.current && !pinned) scheduleClose();
      }}
      onClose={handleClose}
    />,
    overlay,
  );
}

function useHintPosition(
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

  return position;
}
