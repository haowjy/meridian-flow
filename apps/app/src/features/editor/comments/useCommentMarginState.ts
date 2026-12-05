import {
  type RefObject,
  useCallback,
  useLayoutEffect,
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

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      setPaneWidth((prev) => (prev === next ? prev : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();
    return () => observer.disconnect();
  }, [scrollRef]);

  const marginState: CommentMarginState = !hasOpenPassageComments
    ? "none"
    : preference !== null
      ? preference
      : paneWidth >= COMMENT_MARGIN_FIT_WIDTH
        ? "open"
        : "folded";

  const unfoldMargin = useCallback(() => {
    writePreference("open");
  }, []);

  const foldMargin = useCallback(() => {
    writePreference("folded");
  }, []);

  const toggleMargin = useCallback(() => {
    if (marginState === "open") {
      writePreference("folded");
    } else if (marginState === "folded") {
      writePreference("open");
    }
  }, [marginState]);

  return {
    marginState,
    paneWidth,
    unfoldMargin,
    foldMargin,
    toggleMargin,
  };
}
