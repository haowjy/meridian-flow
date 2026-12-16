import { useCallback, useEffect, useRef, useState } from "react";

const DEFAULT_CLOSE_DELAY_MS = 140;

/** Hover-open state with a brief close delay so crossing from trigger to surface stays open. */
export function useHoverOpen(closeDelayMs = DEFAULT_CLOSE_DELAY_MS) {
  const [open, setOpen] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const openNow = useCallback(() => {
    cancelClose();
    setOpen(true);
  }, [cancelClose]);

  const scheduleClose = useCallback(() => {
    cancelClose();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setOpen(false);
    }, closeDelayMs);
  }, [cancelClose, closeDelayMs]);

  const closeNow = useCallback(() => {
    cancelClose();
    setOpen(false);
  }, [cancelClose]);

  const toggle = useCallback(() => {
    cancelClose();
    setOpen((value) => !value);
  }, [cancelClose]);

  useEffect(() => cancelClose, [cancelClose]);

  return { open, openNow, scheduleClose, closeNow, toggle };
}
