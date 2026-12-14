import { markdownCodec } from "@meridian/markup";
import { isBodyText } from "@meridian/prosemirror-schema";
import type { Editor } from "@tiptap/core";
import { Fragment, type Node as PMNode, type Schema, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { markdownClipboardSerializer } from "../markdown-paste";
import { requestInlineCommentReveal } from "./inline-comment-ui";

// A comment's text is the Markdown source of what it hides, as it sits in the file: commenting a
// passage writes its Markdown, uncommenting reads it back, so formatting, links and lists survive.

export const EMPTY_INLINE_COMMENT_PLACEHOLDER = "\u200B";

export function findInlineCommentRun(
  doc: PMNode,
  pos: number,
): { from: number; to: number; text: string } | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const parentStart = $pos.start();
  let runStart = -1;
  let runEnd = -1;
  let runText = "";

  const finish = (): { from: number; to: number; text: string } | null => {
    if (runStart !== -1 && pos >= runStart && pos <= runEnd) {
      return { from: runStart, to: runEnd, text: runText };
    }
    runStart = -1;
    runEnd = -1;
    runText = "";
    return null;
  };

  let offset = 0;
  for (let i = 0; i < $pos.parent.childCount; i++) {
    const child = $pos.parent.child(i);
    const childFrom = parentStart + offset;
    const childTo = childFrom + child.nodeSize;
    offset += child.nodeSize;
    const hasMark = child.isText && child.marks.some((m) => m.type.name === "inline_comment");
    if (hasMark) {
      if (runStart === -1) runStart = childFrom;
      runEnd = childTo;
      runText += child.text ?? "";
    } else {
      const hit = finish();
      if (hit) return hit;
    }
  }
  return finish();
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

export function uncommentedInline(schema: Schema, source: string): Fragment {
  const cleaned = source.replace(/\u200B/g, "");
  const blocks = uncommented(schema, cleaned);
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only && isBodyText(only)) return only.content;
  return cleaned ? Fragment.from(schema.text(cleaned)) : Fragment.empty;
}

/** Replaces the inline comment mark range `[from, to]` with the prose its text describes. */
export function uncommentInlineRange(editor: Editor, from: number, to: number): boolean {
  const { state } = editor;
  const raw = state.doc.textBetween(from, to, "");
  const prose = uncommentedInline(state.schema, raw);
  const tr = state.tr.replaceWith(from, to, prose);
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(from, tr.doc.content.size))));
  tr.setStoredMarks([]);
  editor.view.dispatch(tr);
  return true;
}

/** Replaces the comment block at `pos` with the prose its text describes, caret at its start. */
export function uncommentBlock(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const comment = state.doc.nodeAt(pos);
  if (comment?.type.name !== "comment_block") return false;
  const prose = uncommented(state.schema, comment.textContent);
  const tr = state.tr.replaceWith(
    pos,
    pos + comment.nodeSize,
    prose.length > 0 ? prose : state.schema.nodes.paragraph.create(),
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos + 1, tr.doc.content.size))));
  editor.view.dispatch(tr);
  return true;
}

/** Turn into → Inline comment: uncomments a comment block/run, comments part of a paragraph inline, or comments whole blocks. */
export function toggleComment(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection, schema } = state;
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
    // Spaces at the selection's edges stay in the prose around the comment.
    let { from, to } = selection;
    while (from < to && state.doc.textBetween(from, from + 1) === " ") from += 1;
    while (to > from && state.doc.textBetween(to - 1, to) === " ") to -= 1;
    const text = commentSource(view, state.doc.slice(from, to).content);
    const mark = schema.marks.inline_comment.create({ syntax: "html" });
    const value = text.length > 0 ? text : EMPTY_INLINE_COMMENT_PLACEHOLDER;
    const tr = state.tr.replaceWith(from, to, schema.text(value, [mark]));
    tr.setSelection(TextSelection.create(tr.doc, from + value.length));
    tr.setStoredMarks([mark]);
    view.dispatch(tr);
    view.focus();
    return true;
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
  view.dispatch(tr);
  view.focus();
  return true;
}
