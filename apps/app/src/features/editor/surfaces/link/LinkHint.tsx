import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  type LinkHint as LinkHintTarget,
  type LinkRange,
  linkAt,
  linkTargetHref,
} from "@/core/editor/links";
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

export function LinkHint({ editor, hint }: { editor: Editor; hint: LinkHintTarget | null }) {
  const surface = useLinkSurface(editor);
  const suppressed = useChromeSuppressed(editor);
  const internalLinksHidden =
    !editor.isDestroyed && Boolean(editor.view.dom.closest('[data-hide-internal-links="true"]'));
  const effectiveHint =
    hint && internalLinksHidden && hint.target.kind !== "external" ? null : hint;
  const [heldHint, setHeldHint] = useState<LinkHintTarget | null>(effectiveHint);
  const pointerInCardRef = useRef(false);
  const closeTimerRef = useRef<number | null>(null);
  const latestHintRef = useRef(effectiveHint);
  latestHintRef.current = effectiveHint;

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

  useEffect(() => {
    if (suppressed) {
      cancelClose();
      pointerInCardRef.current = false;
      setHeldHint(null);
      return;
    }
    if (effectiveHint) {
      cancelClose();
      setHeldHint(effectiveHint);
      return;
    }
    if (!pointerInCardRef.current) {
      scheduleClose();
    }
  }, [effectiveHint, suppressed, cancelClose, scheduleClose]);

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
      const pos = editor.view.posAtDOM(shown.element, 0);
      const found = linkAt(editor.state, pos + 1) ?? linkAt(editor.state, pos);
      return found ? { from: found.from, to: found.to } : null;
    } catch {
      return null;
    }
  }, [editor, shown]);

  const handleClose = useCallback(() => {
    cancelClose();
    pointerInCardRef.current = false;
    setHeldHint(null);
    surface?.showHint(null);
  }, [cancelClose, surface]);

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
        if (!latestHintRef.current) scheduleClose();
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
