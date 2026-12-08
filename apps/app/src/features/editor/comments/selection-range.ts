import { hiddenEntry, parseToolAddress } from "@meridian/contracts/address";
import type { CommentRange } from "@meridian/contracts/comments";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import type { CreatableLinkScheme } from "@/core/editor/links";
import { isCreatableLinkScheme } from "@/core/editor/links";

export type CapturedCommentSelection = {
  range: CommentRange | undefined;
  passage: string;
  /** Top of the selection's first line, in the scroll container's content coordinates. */
  anchorTop: number;
  from: number;
  to: number;
  top: number;
  left: number;
};

export function captureCommentSelection(
  editor: Editor,
  scrollContainer: HTMLElement | null,
): CapturedCommentSelection {
  const { state, view } = editor;
  const { from, to, empty } = state.selection;

  const containerRect = scrollContainer?.getBoundingClientRect();
  const scrollTop = scrollContainer?.scrollTop ?? 0;
  const scrollLeft = scrollContainer?.scrollLeft ?? 0;
  const coords = view.coordsAtPos(from);
  const top = containerRect ? coords.bottom - containerRect.top + scrollTop + 8 : 64;
  const anchorTop = containerRect ? coords.top - containerRect.top + scrollTop : 48;
  const left = containerRect ? coords.left - containerRect.left + scrollLeft : 32;

  if (empty) {
    return { range: undefined, passage: "", anchorTop, from, to, top, left };
  }

  let startPoint: { blockId: string; offset: number } | null = null;
  let endPoint: { blockId: string; offset: number } | null = null;

  const $from = state.doc.resolve(from);
  if ($from.parent.isTextblock && typeof $from.parent.attrs.id === "string") {
    startPoint = { blockId: $from.parent.attrs.id, offset: $from.parentOffset };
  }

  const $to = state.doc.resolve(to);
  if ($to.parent.isTextblock && typeof $to.parent.attrs.id === "string") {
    endPoint = { blockId: $to.parent.attrs.id, offset: $to.parentOffset };
  }

  if (!startPoint || !endPoint) {
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock || typeof node.attrs.id !== "string") return;
      const contentStart = pos + 1;
      const contentEnd = pos + node.nodeSize - 1;
      const blockFrom = Math.max(from, contentStart) - contentStart;
      const blockTo = Math.min(to, contentEnd) - contentStart;
      if (blockTo < blockFrom) return;
      if (!startPoint) startPoint = { blockId: node.attrs.id, offset: blockFrom };
      endPoint = { blockId: node.attrs.id, offset: blockTo };
    });
  }

  const passage = state.doc.textBetween(from, to, "\n\n").trim();
  const range: CommentRange | undefined =
    startPoint && endPoint ? { from: startPoint, to: endPoint } : undefined;

  return { range, passage, anchorTop, from, to, top, left };
}

export type NoteFolderLocation = {
  scheme: CreatableLinkScheme;
  folderPath: string;
};

export function noteFolderForHolder(holderUri: string | null): NoteFolderLocation | null {
  if (!holderUri) return null;
  const parsed = parseToolAddress(holderUri);
  const location = parsed && sourcePathOf(parsed);
  if (!location || !isCreatableLinkScheme(location.scheme)) return null;
  const segments = location.path.split("/").filter(Boolean);
  segments.pop();
  const parentFolder = segments.join("/");
  return {
    scheme: location.scheme,
    folderPath:
      parentFolder && !hiddenEntry(parentFolder) ? `${parentFolder}/.context` : ".context",
  };
}

export function currentFolderForHolder(holderUri: string | null): NoteFolderLocation | null {
  if (!holderUri) return null;
  const parsed = parseToolAddress(holderUri);
  const location = parsed && sourcePathOf(parsed);
  if (!location || !isCreatableLinkScheme(location.scheme)) return null;
  const segments = location.path.split("/").filter(Boolean);
  segments.pop();
  return {
    scheme: location.scheme,
    folderPath: segments.join("/"),
  };
}

const WORD_CHAR = /[\p{L}\p{N}'’-]/u;

/** Selects the word under an empty cursor, as Google Docs does before commenting. False when there is no word there. */
export function selectWordAtCursor(editor: Editor): boolean {
  const { state } = editor;
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return false;
  const text = $from.parent.textBetween(0, $from.parent.content.size, undefined, "\ufffc");
  let start = $from.parentOffset;
  let end = start;
  while (start > 0 && WORD_CHAR.test(text[start - 1] ?? "")) start--;
  while (end < text.length && WORD_CHAR.test(text[end] ?? "")) end++;
  if (start === end) return false;
  const base = $from.start();
  editor.commands.setTextSelection({ from: base + start, to: base + end });
  return true;
}
