import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { InlineCommentDisplay } from "@/core/editor/extensions/inline-comment-ui";
import { COMMENT_MARGIN_FIT_WIDTH } from "../editor-column";

export type EditorViewMode = "writing" | "review" | "clean";
export type RightColumnMode = "comments" | "references" | null;
export type { InlineCommentDisplay };

type MarginPreference = "open" | "folded" | null;

const STORAGE_KEY = "meridian.editor.comment-margin";
const CHANGE_EVENT = "meridian:comment-margin-change";
const INLINE_COMMENTS_STORAGE_KEY = "meridian.editor.inline-comments";
const INLINE_COMMENTS_CHANGE_EVENT = "meridian:inline-comments-change";

function readInlineCommentPreference(): InlineCommentDisplay {
  if (typeof window === "undefined") return "collapsed";
  try {
    const stored = window.localStorage.getItem(INLINE_COMMENTS_STORAGE_KEY);
    return stored === "collapsed" || stored === "expanded" || stored === "hidden"
      ? stored
      : "collapsed";
  } catch {
    return "collapsed";
  }
}

function writeInlineCommentPreference(next: InlineCommentDisplay): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(INLINE_COMMENTS_STORAGE_KEY, next);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  window.dispatchEvent(new Event(INLINE_COMMENTS_CHANGE_EVENT));
}

function subscribeInlineComments(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === INLINE_COMMENTS_STORAGE_KEY || event.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(INLINE_COMMENTS_CHANGE_EVENT, listener);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(INLINE_COMMENTS_CHANGE_EVENT, listener);
  };
}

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
  hasReferences: boolean,
) {
  const preference = useSyncExternalStore<MarginPreference>(subscribe, readPreference, () => null);
  const inlineCommentPreference = useSyncExternalStore<InlineCommentDisplay>(
    subscribeInlineComments,
    readInlineCommentPreference,
    () => "collapsed",
  );
  const [viewMode, setViewModeState] = useState<EditorViewMode>("writing");
  const [paneWidth, setPaneWidth] = useState(0);
  const [wideOverride, setWideOverride] = useState<"references" | "folded" | null>(null);
  const [narrowMode, setNarrowMode] = useState<RightColumnMode>(null);
  const prevFitsRef = useRef<boolean | null>(null);

  const setViewMode = useCallback((next: EditorViewMode) => {
    setViewModeState(next);
    if (next !== "writing") {
      setWideOverride((current) => (current === "references" ? null : current));
      setNarrowMode((current) => (current === "references" ? null : current));
    }
  }, []);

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
    ? wideOverride === "references" && hasReferences
      ? "references"
      : wideOverride === "folded"
        ? null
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

  const rightColumnOpen = rightColumnMode !== null;
  const commentsMarginOpen = rightColumnMode === "comments";

  const ensureCommentsVisible = useCallback(() => {
    setViewModeState((current) => (current === "clean" ? "writing" : current));
  }, []);

  const unfoldMargin = useCallback(() => {
    ensureCommentsVisible();
    if (fits) {
      setWideOverride(null);
      writePreference("open");
    } else {
      setNarrowMode("comments");
    }
  }, [ensureCommentsVisible, fits]);

  const foldRightColumn = useCallback(() => {
    if (fits) {
      if (rightColumnMode === "comments") {
        setWideOverride(null);
        if (hasOpenPassageComments) writePreference("folded");
      } else {
        setWideOverride(hasOpenPassageComments ? "folded" : null);
      }
    } else {
      setNarrowMode(null);
    }
  }, [fits, hasOpenPassageComments, rightColumnMode]);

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
      setViewMode("writing");
      if (fits) {
        setWideOverride("references");
      } else {
        setNarrowMode("references");
      }
    }
  }, [fits, foldRightColumn, hasReferences, rightColumnMode, setViewMode]);

  const effectiveInlineComments: InlineCommentDisplay =
    viewMode === "clean" ? "hidden" : inlineCommentPreference;

  const setInlineCommentDisplay = useCallback((next: InlineCommentDisplay) => {
    writeInlineCommentPreference(next);
    if (next !== "hidden") {
      setViewModeState((current) => (current === "clean" ? "writing" : current));
    }
  }, []);

  const revealInlineComments = useCallback(() => {
    setViewModeState((current) => (current === "clean" ? "writing" : current));
    if (readInlineCommentPreference() === "hidden") {
      writeInlineCommentPreference("collapsed");
    }
  }, []);

  return {
    viewMode,
    setViewMode,
    effectiveInlineComments,
    setInlineCommentDisplay,
    revealInlineComments,
    commentsVisible,
    ensureCommentsVisible,
    rightColumnMode,
    rightColumnOpen,
    commentsMarginOpen,
    unfoldMargin,
    toggleMargin,
    toggleReferences,
  };
}
