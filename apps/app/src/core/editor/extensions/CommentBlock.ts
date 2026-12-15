import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import { documentNodes } from "@meridian/prosemirror-schema";
import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import { extendSelectionIntoCommentBlock, fencedBlockKeymap, leaveBlock } from "./code-cursor";
import {
  commentBlockOf,
  getInlineCommentState,
  inlineCommentDisplayKey,
  requestInlineCommentReveal,
  uncommentBlock,
} from "./comment-conversion";

const { attrs: _attrs, ...structure } = documentNodes.comment_block;

export const CommentBlock = Node.create({
  name: "comment_block",
  // Run ahead of MarkdownAutoformatExtension (200) and TipTap's default Keymap (100).
  priority: 250,
  ...structure,

  addAttributes() {
    return {
      syntax: {
        default: "html",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-comment-syntax") ?? "html",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-comment-syntax": String(attributes.syntax ?? "html"),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-comment-block]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-comment-block": "" }), 0];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CommentBlockNodeView);
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput(view, from, to, text) {
            const { state } = view;
            const $from = state.doc.resolve(from);
            if ($from.parent.type.name !== "comment_block") return false;
            const block = $from.parent;
            if (block.textContent.includes("\n")) return false;
            const syntax = block.attrs.syntax === "obsidian" ? "obsidian" : "html";
            const closer = syntax === "obsidian" ? "%%" : "-->";
            const startOffset = from - $from.start();
            const endOffset = to - $from.start();
            const prefix = block.textContent.slice(0, startOffset) + text;
            if (!prefix.endsWith(closer)) return false;
            const body = prefix.slice(0, -closer.length).trim();
            const suffix = block.textContent.slice(endOffset);
            const { paragraph } = state.schema.nodes;
            const markType = state.schema.marks.inline_comment;
            if (!paragraph || !markType) return false;
            const mark = markType.create({ syntax });
            const commentText = body.length > 0 ? body : EMPTY_INLINE_COMMENT_PLACEHOLDER;
            const children =
              suffix.length > 0
                ? [state.schema.text(commentText, [mark]), state.schema.text(suffix)]
                : [state.schema.text(commentText, [mark])];
            const paraNode = paragraph.create(null, children);
            const blockPos = $from.before();
            const tr = state.tr
              .replaceWith(blockPos, $from.after(), paraNode)
              .setMeta(inlineCommentDisplayKey, { collapse: blockPos });
            const caretPos = blockPos + 1 + commentText.length;
            tr.setSelection(TextSelection.create(tr.doc, caretPos)).setStoredMarks([]);
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },

  addInputRules() {
    const editor = this.editor;
    // `<!-- ` or `%% ` at the start of a paragraph comments the paragraph out.
    return (
      [
        ["html", /^<!--\s$/],
        ["obsidian", /^%%\s$/],
      ] as const
    ).map(
      ([syntax, find]) =>
        new InputRule({
          find,
          handler: ({ state, range }) => {
            const { $from } = state.selection;
            if ($from.parent.type.name !== "paragraph") return null;
            const pos = $from.before();
            const rest = state.doc.slice(range.to, $from.end()).content;
            state.tr.replaceWith(
              pos,
              $from.after(),
              commentBlockOf(editor.view, Fragment.from($from.parent.copy(rest)), syntax),
            );
            state.tr.setSelection(TextSelection.create(state.tr.doc, pos + 1));
            state.tr.setMeta(inlineCommentDisplayKey, { expand: pos });
            requestInlineCommentReveal(editor);
          },
        }),
    );
  },

  addKeyboardShortcuts() {
    const isHidden = () => getInlineCommentState(this.editor.state).display === "hidden";

    const collapseOnExit = (tr: Transaction, blockPos: number) => {
      if (tr.doc.nodeAt(blockPos)?.type.name === this.name) {
        tr.setMeta(inlineCommentDisplayKey, { collapse: blockPos });
      }
    };

    return {
      ...fencedBlockKeymap(this.name, {
        isHidden,
        unwrap: (editor, blockPos, caret) => uncommentBlock(editor, blockPos, caret),
        onExit: collapseOnExit,
        handleOuterBoundaries: true,
      }),
      "Shift-ArrowLeft": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, false, isHidden()),
      "Shift-ArrowRight": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, false, isHidden()),
      "Shift-ArrowUp": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, true, isHidden()),
      "Shift-ArrowDown": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, true, isHidden()),
      Escape: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type.name !== this.name) return false;
        const blockPos = $from.before();
        const tr = state.tr.setMeta(inlineCommentDisplayKey, { collapse: blockPos });
        if (!leaveBlock(tr, $from, isHidden())) return false;
        view.dispatch(tr);
        return true;
      },
    };
  },
});
