import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { COMMENT_MARGIN_FIT_WIDTH, type CommentMarginState } from "../editor-column";
import type { EditorViewMode } from "../surfaces/toolbar/DocumentToolbar";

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
  hasReferences = true,
) {
  const preference = useSyncExternalStore<MarginPreference>(subscribe, readPreference, () => null);
  const [viewMode, setViewMode] = useState<EditorViewMode>("writing");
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
  const commentsVisible = viewMode !== "clean";
  const referencesVisible = viewMode === "writing";

  const rawRightColumnMode: RightColumnMode = fits
    ? wideReferencesOpen && hasReferences
      ? "references"
      : hasOpenPassageComments && (preference ?? "open") === "open"
        ? "comments"
        : null
    : narrowMode === "references" && hasReferences
      ? "references"
      : narrowMode === "comments" && hasOpenPassageComments
        ? "comments"
        : null;

  const rightColumnMode: RightColumnMode =
    rawRightColumnMode === "comments" && !commentsVisible
      ? null
      : rawRightColumnMode === "references" && !referencesVisible
        ? null
        : rawRightColumnMode;

  const frameMarginState: CommentMarginState =
    rightColumnMode !== null
      ? "open"
      : hasOpenPassageComments && commentsVisible
        ? "folded"
        : "none";

  const marginState: CommentMarginState =
    rightColumnMode === "comments"
      ? "open"
      : rightColumnMode === "references"
        ? "none"
        : hasOpenPassageComments && commentsVisible
          ? "folded"
          : "none";

  const ensureCommentsVisible = useCallback(() => {
    setViewMode((current) => (current === "clean" ? "writing" : current));
  }, []);

  const unfoldMargin = useCallback(() => {
    ensureCommentsVisible();
    if (fits) {
      setWideReferencesOpen(false);
      writePreference("open");
    } else {
      setNarrowMode("comments");
    }
  }, [ensureCommentsVisible, fits]);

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
      ensureCommentsVisible();
      foldRightColumn();
      return;
    }
    if (rightColumnMode === "comments") {
      foldRightColumn();
    } else {
      unfoldMargin();
    }
  }, [
    ensureCommentsVisible,
    foldRightColumn,
    hasOpenPassageComments,
    rightColumnMode,
    unfoldMargin,
  ]);

  const toggleReferences = useCallback(() => {
    if (!hasReferences) {
      foldRightColumn();
      return;
    }
    if (rightColumnMode === "references") {
      foldRightColumn();
    } else {
      ensureCommentsVisible();
      if (fits) {
        setWideReferencesOpen(true);
      } else {
        setNarrowMode("references");
      }
    }
  }, [ensureCommentsVisible, fits, foldRightColumn, hasReferences, rightColumnMode]);

  return {
    viewMode,
    setViewMode,
    commentsVisible,
    ensureCommentsVisible,
    rightColumnMode,
    frameMarginState,
    marginState,
    unfoldMargin,
    toggleMargin,
    toggleReferences,
    foldRightColumn,
  };
}
