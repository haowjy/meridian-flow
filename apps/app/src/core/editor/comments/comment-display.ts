import type { CommentStatus } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";

export const COMMENT_MARK_NAME = "comment";

export type CommentClickHandler = (commentId: string, anchor: HTMLElement) => void;

export type CommentDisplayStore = {
  readonly statuses: ReadonlyMap<string, CommentStatus>;
  readonly activeCommentId: string | null;
  readonly hoveredCommentId: string | null;
  subscribe(listener: () => void): () => void;
  setStatuses(statuses: ReadonlyMap<string, CommentStatus>): void;
  setActiveCommentId(commentId: string | null): void;
  setHoveredCommentId(commentId: string | null): void;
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
    },
  };
}

export function getCommentDisplay(editor: Editor | null | undefined): CommentDisplayStore | null {
  if (!editor || editor.isDestroyed) return null;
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
