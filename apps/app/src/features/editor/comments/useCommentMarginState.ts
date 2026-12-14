import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { InlineCommentDisplay } from "@/core/editor/extensions/comment-conversion";
import { COMMENT_MARGIN_FIT_WIDTH } from "../editor-column";

export type EditorViewMode = "writing" | "review" | "clean";
export type RightColumnMode = "comments" | "references" | null;
export type { InlineCommentDisplay };

type MarginPreference = "open" | "folded" | null;

/** One setting kept in localStorage, shared live across this tab's editors and other tabs. */
function storedPreference<T extends string>(key: string, values: readonly T[]) {
  const changeEvent = `meridian:${key}-change`;
  const read = (): T | null => {
    if (typeof window === "undefined") return null;
    try {
      const stored = window.localStorage.getItem(key);
      return values.find((value) => value === stored) ?? null;
    } catch {
      return null;
    }
  };
  const write = (next: T): void => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    window.dispatchEvent(new Event(changeEvent));
  };
  const subscribe = (listener: () => void): (() => void) => {
    if (typeof window === "undefined") return () => {};
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === null) listener();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(changeEvent, listener);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(changeEvent, listener);
    };
  };
  return { read, write, subscribe };
}

const marginPreference = storedPreference("meridian.editor.comment-margin", [
  "open",
  "folded",
] as const);
const inlineCommentPreference = storedPreference<InlineCommentDisplay>(
  "meridian.editor.inline-comments",
  ["collapsed", "expanded", "hidden"],
);

export function useCommentMarginState(
  scrollRef: RefObject<HTMLDivElement | null>,
  hasOpenPassageComments: boolean,
  hasReferences: boolean,
) {
  const preference = useSyncExternalStore<MarginPreference>(
    marginPreference.subscribe,
    marginPreference.read,
    () => null,
  );
  const inlineComments =
    useSyncExternalStore(
      inlineCommentPreference.subscribe,
      inlineCommentPreference.read,
      () => null,
    ) ?? "collapsed";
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
      marginPreference.write("open");
    } else {
      setNarrowMode("comments");
    }
  }, [ensureCommentsVisible, fits]);

  const foldRightColumn = useCallback(() => {
    if (fits) {
      if (rightColumnMode === "comments") {
        setWideOverride(null);
        if (hasOpenPassageComments) marginPreference.write("folded");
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
    viewMode === "clean" ? "hidden" : inlineComments;

  const setInlineCommentDisplay = useCallback((next: InlineCommentDisplay) => {
    inlineCommentPreference.write(next);
    if (next !== "hidden") {
      setViewModeState((current) => (current === "clean" ? "writing" : current));
    }
  }, []);

  const revealInlineComments = useCallback(() => {
    setViewModeState((current) => (current === "clean" ? "writing" : current));
    if (inlineCommentPreference.read() === "hidden") inlineCommentPreference.write("collapsed");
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
