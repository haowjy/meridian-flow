import { parseLinkRef } from "@meridian/contracts";
import { classifyDocumentKind, parseToolAddress, resolveHref } from "@meridian/contracts/address";
import type { CommentStatus } from "@meridian/contracts/comments";
import { sourcePathOf } from "@meridian/contracts/protocol";

import { chipLinkTarget } from "./link-chip";
import {
  type LinkAnswerCache,
  type LinkKey,
  type LinkResolutionEntry,
  linkKeyOfMark,
} from "./link-resolution";
import { type LinkTarget, linkTargetHref } from "./link-target";

/** Notes render as ordinary document links: only comments get their own look. */
export type EditorLinkKind = "comment" | "document" | "external";

export function classifyLinkKind(
  target: LinkTarget,
  entry: LinkResolutionEntry | null,
  baseUri: string | null,
): EditorLinkKind {
  if (target.kind === "external") return "external";
  if (entry?.state === "document") {
    const parsed = parseToolAddress(entry.document.uri);
    const path = (parsed && sourcePathOf(parsed)?.path) ?? entry.document.path;
    return editorKind(path);
  }
  const href = linkTargetHref(target);
  const holder = baseUri ? parseToolAddress(baseUri) : null;
  const resolved = resolveHref(href, holder);
  const path = (resolved && sourcePathOf(resolved)?.path) ?? href;
  return editorKind(path);
}

function editorKind(path: string): EditorLinkKind {
  return classifyDocumentKind(path) === "comment" ? "comment" : "document";
}

export function commentDocumentIdOf(
  entry: LinkResolutionEntry | null,
  key: Pick<LinkKey, "ref">,
): string | null {
  if (entry?.state === "document") return entry.document.documentId;
  const ref = parseLinkRef(key.ref);
  return ref?.kind === "doc" ? ref.documentId : null;
}

export function isCommentLinkMark(
  attrs: { readonly [attribute: string]: unknown },
  resolution: LinkAnswerCache | null,
): boolean {
  const key = linkKeyOfMark(attrs);
  const target = chipLinkTarget(key.href);
  if (!target) return false;
  const entry = resolution?.read(key) ?? null;
  return classifyLinkKind(target, entry, resolution?.baseUri ?? null) === "comment";
}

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
