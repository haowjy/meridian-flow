import type { Editor } from "@tiptap/core";

import type { CommentDisplayStore } from "./comment-display";
import type { LinkRequester } from "./link-requester";
import type { LinkAnswerCache } from "./link-resolution";
import type { LinkSurface } from "./link-surface";

export const LINK_SURFACE_NAME = "meridianLinkSurface";

export type MountedLinks = {
  resolution: LinkAnswerCache;
  requester: LinkRequester;
  comments: CommentDisplayStore;
};

export type LinkSurfaceStorage = MountedLinks & { surface: LinkSurface };

declare module "@tiptap/core" {
  interface Storage {
    meridianLinkSurface: LinkSurfaceStorage;
  }
}

export function getLinkSurface(editor: Editor | null | undefined): LinkSurface | null {
  if (!editor || editor.isDestroyed) return null;
  return editor.storage[LINK_SURFACE_NAME]?.surface ?? null;
}

export function getLinkAnswerCache(editor: Editor | null | undefined): LinkAnswerCache | null {
  if (!editor || editor.isDestroyed) return null;
  return editor.storage[LINK_SURFACE_NAME]?.resolution ?? null;
}

export function getCommentDisplay(editor: Editor | null | undefined): CommentDisplayStore | null {
  if (!editor || editor.isDestroyed) return null;
  return editor.storage[LINK_SURFACE_NAME]?.comments ?? null;
}

/**
 * The cache and requester for a view built while its editor is constructing,
 * when `isDestroyed` still reads true: a mark or node view must watch its key
 * at mount, or a link already in the document is never asked about.
 */
export function mountedLinks(editor: Editor): MountedLinks | null {
  const storage = editor.storage[LINK_SURFACE_NAME];
  return storage
    ? { resolution: storage.resolution, requester: storage.requester, comments: storage.comments }
    : null;
}
