import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { COMMENT_MARGIN_FIT_WIDTH, type CommentMarginState } from "../editor-column";

export type RightColumnMode = "comments" | "references" | null;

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
  const [wideReferencesOpen, setWideReferencesOpen] = useState(false);
  const [narrowMode, setNarrowMode] = useState<RightColumnMode>(null);
  const prevFitsRef = useRef<boolean | null>(null);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.clientWidth;
      const nextFits = next >= COMMENT_MARGIN_FIT_WIDTH;
      if (prevFitsRef.current === true && !nextFits) {
        setNarrowMode(null);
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

  const rightColumnMode: RightColumnMode = fits
    ? wideReferencesOpen
      ? "references"
      : hasOpenPassageComments && (preference ?? "open") === "open"
        ? "comments"
        : null
    : narrowMode === "references"
      ? "references"
      : narrowMode === "comments" && hasOpenPassageComments
        ? "comments"
        : null;

  const frameMarginState: CommentMarginState =
    rightColumnMode !== null ? "open" : hasOpenPassageComments ? "folded" : "none";

  const marginState: CommentMarginState =
    rightColumnMode === "references"
      ? "none"
      : rightColumnMode === "comments"
        ? "open"
        : hasOpenPassageComments
          ? "folded"
          : "none";

  const unfoldMargin = useCallback(() => {
    if (fits) {
      setWideReferencesOpen(false);
      writePreference("open");
    } else {
      setNarrowMode("comments");
    }
  }, [fits]);

  const foldRightColumn = useCallback(() => {
    if (fits) {
      setWideReferencesOpen(false);
      if (hasOpenPassageComments) writePreference("folded");
    } else {
      setNarrowMode(null);
    }
  }, [fits, hasOpenPassageComments]);

  const toggleMargin = useCallback(() => {
    if (!hasOpenPassageComments) {
      foldRightColumn();
      return;
    }
    if (rightColumnMode === "comments") {
      foldRightColumn();
    } else {
      unfoldMargin();
    }
  }, [foldRightColumn, hasOpenPassageComments, rightColumnMode, unfoldMargin]);

  const toggleReferences = useCallback(() => {
    if (rightColumnMode === "references") {
      foldRightColumn();
    } else if (fits) {
      setWideReferencesOpen(true);
    } else {
      setNarrowMode("references");
    }
  }, [fits, foldRightColumn, rightColumnMode]);

  return {
    rightColumnMode,
    frameMarginState,
    marginState,
    unfoldMargin,
    toggleMargin,
    toggleReferences,
    foldRightColumn,
  };
}
