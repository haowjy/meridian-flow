import { type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export type FollowMode = "follow" | "free";

const BOTTOM_THRESHOLD_PX = 32;

type Options = {
  scrollRef: RefObject<HTMLElement | null>;
  contentHeight: number;
  initialMode?: FollowMode;
};

function maxScrollTopFrom(contentHeight: number, viewportHeight: number): number {
  return Math.max(contentHeight - viewportHeight, 0);
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT") {
    return true;
  }
  return target.closest('[contenteditable="true"], [role="textbox"]') !== null;
}

export function useChatFollowScroll({
  scrollRef,
  contentHeight,
  initialMode = "follow",
}: Options): {
  mode: FollowMode;
  showJumpToLatest: boolean;
  currentMode: () => FollowMode;
  enterFollow: () => void;
  releaseFollow: () => void;
} {
  const [mode, setMode] = useState<FollowMode>(initialMode);
  const [showJumpToLatest, setShowJumpToLatest] = useState(false);
  // commitMode is the only writer of modeRef; render-time sync would clobber transitions committed between renders.
  const modeRef = useRef<FollowMode>(initialMode);
  const lastScrollTopRef = useRef(0);
  const touchStartYRef = useRef<number | null>(null);
  const contentHeightRef = useRef(contentHeight);
  const viewportHeightRef = useRef(0);
  contentHeightRef.current = contentHeight;

  const maxScrollTop = useCallback(() => {
    const el = scrollRef.current;
    if (viewportHeightRef.current === 0 && el) viewportHeightRef.current = el.clientHeight;
    return maxScrollTopFrom(contentHeightRef.current, viewportHeightRef.current);
  }, [scrollRef]);

  const commitMode = useCallback((next: FollowMode) => {
    modeRef.current = next;
    setMode((current) => (current === next ? current : next));
  }, []);

  const commitJumpVisible = useCallback((visible: boolean) => {
    setShowJumpToLatest((current) => (current === visible ? current : visible));
  }, []);

  const pin = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const target = maxScrollTop();
    if (el.scrollTop !== target) {
      el.scrollTop = target;
    }
    lastScrollTopRef.current = el.scrollTop;
    commitJumpVisible(false);
  }, [commitJumpVisible, maxScrollTop, scrollRef]);

  const reconcileGeometry = useCallback(
    (fromScroll: boolean) => {
      const el = scrollRef.current;
      if (!el) return;
      const max = maxScrollTop();
      const top = el.scrollTop;
      const prevTop = lastScrollTopRef.current;
      lastScrollTopRef.current = top;

      if (max <= 0) {
        commitMode("follow");
        commitJumpVisible(false);
        return;
      }

      const distance = max - top;
      if (modeRef.current === "follow") {
        if (fromScroll && distance > BOTTOM_THRESHOLD_PX) {
          commitMode("free");
          commitJumpVisible(true);
        } else {
          commitJumpVisible(false);
        }
        return;
      }

      if (fromScroll && distance <= BOTTOM_THRESHOLD_PX && top >= prevTop - 1) {
        commitMode("follow");
        commitJumpVisible(false);
        return;
      }

      commitJumpVisible(distance > BOTTOM_THRESHOLD_PX);
    },
    [commitJumpVisible, commitMode, maxScrollTop, scrollRef],
  );

  const enterFollow = useCallback(() => {
    commitMode("follow");
    pin();
  }, [commitMode, pin]);

  const releaseFollow = useCallback(() => {
    if (maxScrollTop() <= 0) return;
    commitMode("free");
  }, [commitMode, maxScrollTop]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      viewportHeightRef.current = el.clientHeight;
      if (modeRef.current === "follow") pin();
      else reconcileGeometry(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pin, reconcileGeometry, scrollRef]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    const releaseOnUpwardIntent = () => {
      if (maxScrollTop() > 0 && el.scrollTop > 0) commitMode("free");
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) releaseOnUpwardIntent();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableTarget(event.target)) return;
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") {
        releaseOnUpwardIntent();
      }
    };
    const onTouchStart = (event: TouchEvent) => {
      touchStartYRef.current = event.touches[0]?.clientY ?? null;
    };
    const onTouchMove = (event: TouchEvent) => {
      const startY = touchStartYRef.current;
      const currentY = event.touches[0]?.clientY;
      if (startY == null || currentY == null) return;
      if (currentY > startY + 2) releaseOnUpwardIntent();
    };
    const onScroll = () => reconcileGeometry(true);

    lastScrollTopRef.current = el.scrollTop;
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("keydown", onKeyDown);
    el.addEventListener("touchstart", onTouchStart, { passive: true });
    el.addEventListener("touchmove", onTouchMove, { passive: true });
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("keydown", onKeyDown);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("scroll", onScroll);
    };
  }, [commitMode, maxScrollTop, reconcileGeometry, scrollRef]);

  useLayoutEffect(() => {
    if (mode === "follow") pin();
    else reconcileGeometry(false);
  }, [contentHeight, mode, pin, reconcileGeometry]);

  const currentMode = useCallback(() => modeRef.current, []);

  return { mode, showJumpToLatest, currentMode, enterFollow, releaseFollow };
}
