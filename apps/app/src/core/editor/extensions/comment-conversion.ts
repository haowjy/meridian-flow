import { EMPTY_INLINE_COMMENT_PLACEHOLDER, markdownCodec } from "@meridian/markup";
import { isBodyText } from "@meridian/prosemirror-schema";
import type { Editor } from "@tiptap/core";
import {
  Fragment,
  type Mark as PMMark,
  type Node as PMNode,
  type Schema,
  Slice,
} from "@tiptap/pm/model";
import { type EditorState, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { markdownClipboardSerializer } from "../markdown-paste";

// A comment's text is the Markdown source of what it hides, as it sits in the file: commenting a
// passage writes its Markdown, uncommenting reads it back, so formatting, links and lists survive.

export type InlineCommentDisplay = "collapsed" | "expanded" | "hidden";

export type InlineCommentDisplayState = {
  display: InlineCommentDisplay;
  expanded: ReadonlySet<number>;
};

export type InlineCommentPluginMeta =
  | { display: InlineCommentDisplay; clearAll?: true }
  | { expand: number; keepInlineIn?: { from: number; to: number } }
  | { collapse: number }
  | { keepInlineIn: { from: number; to: number } }
  | { clearAll: true };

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
  const tr = state.tr.setMeta(inlineCommentDisplayKey, {
    display,
    ...(display === "collapsed" || display === "hidden" ? { clearAll: true as const } : {}),
  });
  // When collapsing or hiding comments, eject a caret parked inside a comment back to prose.
  if (display === "collapsed" || display === "hidden") {
    const { $from } = state.selection;
    if ($from.parent.type.name === "comment_block") {
      const afterPos = Math.min($from.after(), state.doc.content.size);
      tr.setSelection(TextSelection.near(state.doc.resolve(afterPos))).setStoredMarks([]);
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

export type InlineCommentRun = {
  from: number;
  to: number;
  text: string;
  mark: PMMark;
};

export function findInlineCommentRun(doc: PMNode, pos: number): InlineCommentRun | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const parentStart = $pos.start();
  let runStart = -1;
  let runEnd = -1;
  let runText = "";
  let runMark: PMMark | null = null;

  const finish = (): InlineCommentRun | null => {
    if (runStart !== -1 && runMark && pos >= runStart && pos <= runEnd) {
      return { from: runStart, to: runEnd, text: runText, mark: runMark };
    }
    runStart = -1;
    runEnd = -1;
    runText = "";
    runMark = null;
    return null;
  };

  let offset = 0;
  for (let i = 0; i < $pos.parent.childCount; i++) {
    const child = $pos.parent.child(i);
    const childFrom = parentStart + offset;
    const childTo = childFrom + child.nodeSize;
    offset += child.nodeSize;
    const mark = child.isText
      ? (child.marks.find((m) => m.type.name === "inline_comment") ?? null)
      : null;
    if (mark) {
      if (runMark && !runMark.eq(mark)) {
        const hit = finish();
        if (hit) return hit;
      }
      if (runStart === -1) {
        runStart = childFrom;
        runMark = mark;
      }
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

function uncommentedInline(schema: Schema, source: string): Fragment {
  const cleaned = source.replaceAll(EMPTY_INLINE_COMMENT_PLACEHOLDER, "");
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
  tr.setMeta(inlineCommentDisplayKey, { collapse: from });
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
  tr.setMeta(inlineCommentDisplayKey, { collapse: pos });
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
    tr.setMeta(inlineCommentDisplayKey, { expand: from });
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
  tr.setMeta(inlineCommentDisplayKey, { expand: range.start });
  view.dispatch(tr);
  view.focus();
  return true;
}
