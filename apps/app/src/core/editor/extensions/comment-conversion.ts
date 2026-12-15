import { EMPTY_INLINE_COMMENT_PLACEHOLDER, markdownCodec } from "@meridian/markup";
import { isBodyText } from "@meridian/prosemirror-schema";
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import { type EditorState, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { markdownClipboardSerializer } from "../markdown-paste";
import { findMarkRun, leaveBlock, type MarkRun } from "./code-cursor";
import { landAt } from "./nesting";

// A comment's text is the Markdown source of what it hides, as it sits in the file: commenting a
// passage writes its Markdown, uncommenting reads it back, so formatting, links and lists survive.

export type InlineCommentDisplay = "collapsed" | "expanded" | "hidden";

export type InlineCommentDisplayState = {
  display: InlineCommentDisplay;
  expanded: ReadonlySet<number>;
};

export type InlineCommentPluginMeta =
  | { display: InlineCommentDisplay }
  | { expand: number; keepInlineIn?: { from: number; to: number } }
  | { collapse: number }
  | { keepInlineIn: { from: number; to: number } };

export const inlineCommentDisplayKey = new PluginKey<InlineCommentDisplayState>(
  "inlineCommentDisplay",
);

const DEFAULT_DISPLAY_STATE: InlineCommentDisplayState = {
  display: "collapsed",
  expanded: new Set<number>(),
};

export function getInlineCommentState(state: EditorState): InlineCommentDisplayState {
  return inlineCommentDisplayKey.getState(state) ?? DEFAULT_DISPLAY_STATE;
}

export function setInlineCommentDisplay(editor: Editor, display: InlineCommentDisplay): void {
  if (editor.isDestroyed) return;
  const current = getInlineCommentState(editor.state);
  if (current.display === display && display !== "collapsed") return;
  const { state } = editor;
  const tr = state.tr.setMeta(inlineCommentDisplayKey, { display });
  // When collapsing or hiding comments, eject a caret parked inside a comment back to prose.
  if (display === "collapsed" || display === "hidden") {
    const { $from } = state.selection;
    if ($from.parent.type.name === "comment_block") {
      leaveBlock(tr, $from, display === "hidden", true);
      tr.setStoredMarks([]);
    } else {
      const run = findInlineCommentRun(state.doc, $from.pos);
      if (run) {
        // When hiding, land inside adjacent visible prose (not on the display:none span boundary)
        // so Chromium doesn't keep a stale DOM anchor inside the hidden span when focus returns.
        const target =
          display === "hidden"
            ? run.to < $from.end()
              ? run.to + 1
              : run.from > $from.start()
                ? run.from - 1
                : run.to
            : run.to;
        tr.setSelection(TextSelection.create(state.doc, target)).setStoredMarks([]);
      }
    }
  }
  editor.view.dispatch(tr);
}

type InlineCommentStorage = { onReveal?: (() => void) | null };

function inlineCommentStorage(editor: Editor): InlineCommentStorage | undefined {
  return (editor.storage as unknown as { inline_comment?: InlineCommentStorage }).inline_comment;
}

export function setInlineCommentRevealHandler(editor: Editor, handler: (() => void) | null): void {
  const storage = inlineCommentStorage(editor);
  if (storage) storage.onReveal = handler;
}

export function requestInlineCommentReveal(editor: Editor): void {
  inlineCommentStorage(editor)?.onReveal?.();
}

export type InlineCommentRun = MarkRun;

export function findInlineCommentRun(doc: PMNode, pos: number): InlineCommentRun | null {
  return findMarkRun(doc, pos, "inline_comment");
}

function commentSource(view: EditorView, content: Fragment): string {
  return markdownClipboardSerializer(new Slice(content, 0, 0), view).trim();
}

/** A comment block hiding `blocks`, written as their Markdown. */
export function commentBlockOf(
  view: EditorView,
  blocks: Fragment,
  syntax: "html" | "obsidian",
): PMNode {
  const { schema } = view.state;
  const text = commentSource(view, blocks);
  return schema.nodes.comment_block.create({ syntax }, text ? schema.text(text) : null);
}

function uncommented(schema: Schema, source: string): PMNode[] {
  return source.trim() ? markdownCodec({ schema }).parse(source).blocks : [];
}

function uncommentedInline(schema: Schema, source: string): Fragment {
  const cleaned = source.replaceAll(EMPTY_INLINE_COMMENT_PLACEHOLDER, "");
  const blocks = uncommented(schema, cleaned);
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only && isBodyText(only)) return only.content;
  return cleaned ? Fragment.from(schema.text(cleaned)) : Fragment.empty;
}

/** Replaces the inline comment mark range `[from, to]` with the prose its text describes. */
export function uncommentInlineRange(
  editor: Editor,
  from: number,
  to: number,
  caret: "start" | "end" = "start",
): boolean {
  const { state } = editor;
  const raw = state.doc.textBetween(from, to, "");
  const prose = uncommentedInline(state.schema, raw);
  const tr = state.tr.replaceWith(from, to, prose);
  const targetPos = caret === "end" ? from + prose.size : from;
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos, tr.doc.content.size))));
  tr.setStoredMarks([]);
  tr.setMeta(inlineCommentDisplayKey, { collapse: from });
  editor.view.dispatch(tr);
  return true;
}

/** Replaces the comment block at `pos` with the prose its text describes, preserving nesting. */
export function uncommentBlock(
  editor: Editor,
  pos: number,
  caret: "start" | "end" = "start",
): boolean {
  const { state } = editor;
  const comment = state.doc.nodeAt(pos);
  if (comment?.type.name !== "comment_block") return false;
  const parsed = uncommented(state.schema, comment.textContent);
  const blocks = parsed.length > 0 ? parsed : [state.schema.nodes.paragraph.create()];
  const landed = landAt(blocks, comment);
  const insertedSize = landed.reduce((sum, node) => sum + node.nodeSize, 0);
  const tr = state.tr.replaceWith(pos, pos + comment.nodeSize, landed);
  const targetPos = caret === "end" ? pos + insertedSize - 1 : pos + 1;
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(targetPos, tr.doc.content.size))));
  tr.setMeta(inlineCommentDisplayKey, { collapse: pos });
  editor.view.dispatch(tr);
  return true;
}

function wrapInlineCommentRange(editor: Editor, from: number, to: number): boolean {
  const { state, view } = editor;
  const { schema } = state;
  // Spaces at the selection's edges stay in the prose around the comment.
  let start = from;
  let end = to;
  while (start < end && state.doc.textBetween(start, start + 1) === " ") start += 1;
  while (end > start && state.doc.textBetween(end - 1, end) === " ") end -= 1;
  const text = start < end ? commentSource(view, state.doc.slice(start, end).content) : "";
  const mark = schema.marks.inline_comment.create({ syntax: "html" });
  const value = text.length > 0 ? text : EMPTY_INLINE_COMMENT_PLACEHOLDER;
  const tr = state.tr.replaceWith(start, end, schema.text(value, [mark]));
  tr.setSelection(TextSelection.create(tr.doc, start + value.length));
  tr.setStoredMarks([mark]);
  tr.setMeta(inlineCommentDisplayKey, { expand: start });
  view.dispatch(tr);
  view.focus();
  return true;
}

/** Toggles the `inline_comment` mark on the current selection (formatting menu / toolbar). */
export function toggleInlineCommentMark(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection } = state;
  const { $from, $to } = selection;

  const inlineRun = findInlineCommentRun(state.doc, $from.pos);
  if (inlineRun && $to.pos <= inlineRun.to && $from.pos >= inlineRun.from) {
    const done = uncommentInlineRange(editor, inlineRun.from, inlineRun.to);
    view.focus();
    return done;
  }

  if (editor.isActive("inline_comment")) {
    return editor.chain().focus().unsetMark("inline_comment").run();
  }

  requestInlineCommentReveal(editor);

  if ($from.sameParent($to)) {
    return wrapInlineCommentRange(editor, selection.from, selection.to);
  }

  return editor.chain().focus().setMark("inline_comment", { syntax: "html" }).run();
}

/** Turn into → Inline comment: uncomments a comment block/run, comments part of a paragraph inline, or comments whole blocks. */
export function toggleComment(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection } = state;
  const { $from, $to } = selection;

  if ($from.sameParent($to) && $from.parent.type.name === "comment_block") {
    const done = uncommentBlock(editor, $from.before());
    view.focus();
    return done;
  }

  const inlineRun = findInlineCommentRun(state.doc, $from.pos);
  if (inlineRun && $to.pos <= inlineRun.to && $from.pos >= inlineRun.from) {
    const done = uncommentInlineRange(editor, inlineRun.from, inlineRun.to);
    view.focus();
    return done;
  }

  requestInlineCommentReveal(editor);

  const partOfParagraph =
    !selection.empty &&
    $from.sameParent($to) &&
    $from.parent.type.name === "paragraph" &&
    ($from.parentOffset > 0 || $to.parentOffset < $from.parent.content.size);
  if (partOfParagraph) {
    return wrapInlineCommentRange(editor, selection.from, selection.to);
  }

  const range = $from.blockRange($to);
  if (!range) return false;
  const tr = state.tr.replaceWith(
    range.start,
    range.end,
    commentBlockOf(view, state.doc.slice(range.start, range.end).content, "html"),
  );
  tr.setSelection(
    TextSelection.near(tr.doc.resolve(Math.min(range.start + 1, tr.doc.content.size))),
  );
  tr.setMeta(inlineCommentDisplayKey, { expand: range.start });
  view.dispatch(tr);
  view.focus();
  return true;
}
