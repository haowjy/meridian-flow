import type { CommentStatus } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import type { EditorView } from "@tiptap/pm/view";

export const COMMENT_MARK_NAME = "comment";

export type CommentClickHandler = (commentId: string, anchor: HTMLElement) => void;

export type CommentPasteMoveHandler = (
  movesBySource: ReadonlyMap<string, readonly string[]>,
  view: EditorView,
) => void;

export type CommentChapterContext = {
  documentId: string;
  onPasteMoveComments: CommentPasteMoveHandler;
};

export type CommentDisplayStore = {
  readonly statuses: ReadonlyMap<string, CommentStatus>;
  readonly activeCommentId: string | null;
  readonly hoveredCommentId: string | null;
  readonly context: CommentChapterContext | null;
  subscribe(listener: () => void): () => void;
  setStatuses(statuses: ReadonlyMap<string, CommentStatus>): void;
  setActiveCommentId(commentId: string | null): void;
  setHoveredCommentId(commentId: string | null): void;
  setContext(context: CommentChapterContext | null): void;
  setPendingCut(sourceDocumentId: string, ids: ReadonlySet<string>): void;
  clearPendingCut(): void;
  cutSourceFor(commentId: string): string | null;
  registerClickHandler(handler: CommentClickHandler): () => void;
  notifyClick(commentId: string, anchor: HTMLElement): void;
  destroy(): void;
};

export type CommentMarkStorage = {
  store: CommentDisplayStore;
};

declare module "@tiptap/core" {
  interface Storage {
    comment: CommentMarkStorage;
  }
}

export function createCommentDisplayStore(): CommentDisplayStore {
  const listeners = new Set<() => void>();
  let statuses: ReadonlyMap<string, CommentStatus> = new Map();
  let activeCommentId: string | null = null;
  let hoveredCommentId: string | null = null;
  let context: CommentChapterContext | null = null;
  let pendingCut: { sourceDocumentId: string; ids: ReadonlySet<string> } | null = null;
  let clickHandler: CommentClickHandler | null = null;

  const publish = () => {
    for (const listener of listeners) listener();
  };

  return {
    get statuses() {
      return statuses;
    },
    get activeCommentId() {
      return activeCommentId;
    },
    get hoveredCommentId() {
      return hoveredCommentId;
    },
    get context() {
      return context;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setStatuses(next) {
      if (sameStatusMap(statuses, next)) return;
      statuses = next;
      publish();
    },
    setActiveCommentId(next) {
      if (activeCommentId === next) return;
      activeCommentId = next;
      publish();
    },
    setHoveredCommentId(next) {
      if (hoveredCommentId === next) return;
      hoveredCommentId = next;
      publish();
    },
    setContext(next) {
      context = next;
    },
    setPendingCut(sourceDocumentId, ids) {
      pendingCut = { sourceDocumentId, ids };
    },
    clearPendingCut() {
      pendingCut = null;
    },
    cutSourceFor(commentId) {
      return pendingCut?.ids.has(commentId) ? pendingCut.sourceDocumentId : null;
    },
    registerClickHandler(handler) {
      clickHandler = handler;
      return () => {
        if (clickHandler === handler) clickHandler = null;
      };
    },
    notifyClick(commentId, anchor) {
      clickHandler?.(commentId, anchor);
    },
    destroy() {
      listeners.clear();
      clickHandler = null;
      context = null;
      pendingCut = null;
    },
  };
}

export function getCommentDisplay(editor: Editor | null | undefined): CommentDisplayStore | null {
  if (!editor || editor.isDestroyed) return null;
  return editor.storage[COMMENT_MARK_NAME]?.store ?? null;
}

/**
 * The display store for a mark view built while its editor is constructing,
 * when `isDestroyed` still reads true: a comment mark view must subscribe at
 * mount, or marks already in the document never repaint when statuses arrive.
 */
export function mountedCommentDisplay(editor: Editor): CommentDisplayStore | null {
  return editor.storage[COMMENT_MARK_NAME]?.store ?? null;
}

function sameStatusMap(
  left: ReadonlyMap<string, CommentStatus>,
  right: ReadonlyMap<string, CommentStatus>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    if (right.get(key) !== value) return false;
  }
  return true;
}
