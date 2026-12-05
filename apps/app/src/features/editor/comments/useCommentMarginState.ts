import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { COMMENT_MARGIN_FIT_WIDTH, type CommentMarginState } from "../editor-column";

type MarginPreference = "open" | "folded" | null;

const STORAGE_KEY = "meridian.editor.comment-margin";
const CHANGE_EVENT = "meridian:comment-margin-change";

function readPreference(): MarginPreference {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === "open" || stored === "folded" ? stored : null;
  } catch {
    return null;
  }
}

function writePreference(next: "open" | "folded"): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

function subscribe(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(CHANGE_EVENT, listener);
  };
}

export function useCommentMarginState(
  scrollRef: RefObject<HTMLDivElement | null>,
  hasOpenPassageComments: boolean,
) {
  const preference = useSyncExternalStore<MarginPreference>(subscribe, readPreference, () => null);
  const [paneWidth, setPaneWidth] = useState(0);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const prevFitsRef = useRef<boolean | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      const nextFits = next >= COMMENT_MARGIN_FIT_WIDTH;
      if (prevFitsRef.current === true && !nextFits) {
        setNarrowOpen(false);
      }
      prevFitsRef.current = nextFits;
      setPaneWidth((prev) => (prev === next ? prev : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [scrollRef]);

  const fits = paneWidth >= COMMENT_MARGIN_FIT_WIDTH;

  const marginState: CommentMarginState = !hasOpenPassageComments
    ? "none"
    : fits
      ? (preference ?? "open")
      : narrowOpen
        ? "open"
        : "folded";

  const unfoldMargin = useCallback(() => {
    if (fits) writePreference("open");
    else setNarrowOpen(true);
  }, [fits]);

  const toggleMargin = useCallback(() => {
    if (marginState === "none") return;
    const next = marginState === "open" ? "folded" : "open";
    if (fits) writePreference(next);
    else setNarrowOpen(next === "open");
  }, [fits, marginState]);

  return {
    marginState,
    unfoldMargin,
    toggleMargin,
  };
}
