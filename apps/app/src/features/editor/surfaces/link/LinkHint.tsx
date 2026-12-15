import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  type LinkHint as LinkHintTarget,
  type LinkRange,
  linkTargetHref,
} from "@/core/editor/links";
import { linkAtElement } from "@/core/editor/links/editor";
import {
  manuscriptOverlay,
  useAnchorRect,
  useChromeSuppressed,
  useFadeHold,
  useHintPosition,
} from "@/features/editor/chrome";

import { LinkPreviewCard } from "./LinkPreviewCard";
import { useLinkResolution } from "./useLinkResolution";
import { useLinkSurface } from "./useLinkSurface";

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

  if (!shown || !href || !position || !overlay || typeof document === "undefined") return null;

  return createPortal(
    <LinkPreviewCard
      cardRef={setElement}
      editor={editor}
      target={shown.target}
      refValue={shown.ref}
      resolution={resolution}
      range={range}
      visible={visible}
      style={position}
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
