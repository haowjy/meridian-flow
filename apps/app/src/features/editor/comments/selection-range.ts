import { parseToolAddress } from "@meridian/contracts/address";
import type { CommentRange } from "@meridian/contracts/comments";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import type { CreatableLinkScheme } from "@/core/editor/links";
import { isCreatableLinkScheme } from "@/core/editor/links";

export type CapturedCommentSelection = {
  range: CommentRange | undefined;
  passage: string;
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
  const coords = view.coordsAtPos(from);
  const top = containerRect ? coords.bottom - containerRect.top + scrollTop + 8 : 64;
  const left = containerRect ? coords.left - containerRect.left : 32;

  if (empty) {
    return { range: undefined, passage: "", top, left };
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

  return { range, passage, top, left };
}

export function noteSlugFromText(text: string): string {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  return words.join("-") || "note";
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
    folderPath: parentFolder ? `${parentFolder}/.context` : ".context",
  };
}
