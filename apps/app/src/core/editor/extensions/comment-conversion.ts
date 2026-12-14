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
  const blocks = uncommented(schema, source);
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only && isBodyText(only)) return only.content;
  return source ? Fragment.from(schema.text(source)) : Fragment.empty;
}

/** Replaces the inline comment at `pos` with the prose its text describes, caret at its start. */
export function uncommentInline(editor: Editor, pos: number): boolean {
  const { state } = editor;
  const comment = state.doc.nodeAt(pos);
  if (comment?.type.name !== "inline_comment") return false;
  const prose = uncommentedInline(state.schema, comment.textContent);
  const tr = state.tr.replaceWith(pos, pos + comment.nodeSize, prose);
  tr.setSelection(TextSelection.near(tr.doc.resolve(Math.min(pos, tr.doc.content.size))));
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

/** Turn into → Inline comment: uncomments a comment block, comments part of a paragraph inline, or comments whole blocks. */
export function toggleComment(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection, schema } = state;
  const { $from, $to } = selection;

  if ($from.sameParent($to) && $from.parent.type.name === "comment_block") {
    const done = uncommentBlock(editor, $from.before());
    view.focus();
    return done;
  }

  if ($from.sameParent($to) && $from.parent.type.name === "inline_comment") {
    const done = uncommentInline(editor, $from.before());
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
    const commentNode = schema.nodes.inline_comment.create(
      { syntax: "html" },
      text ? schema.text(text) : null,
    );
    const tr = state.tr.replaceWith(from, to, commentNode);
    tr.setSelection(TextSelection.create(tr.doc, from + 1 + text.length));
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
