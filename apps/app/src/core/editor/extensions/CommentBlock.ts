import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import { documentNodes } from "@meridian/prosemirror-schema";
import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { Plugin, Selection, TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { exitFence } from "../objects";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import {
  extendSelectionIntoCommentBlock,
  fencedBlockExitKeymap,
  findAdjacentVisibleBlock,
  stepAcrossBlockBoundary,
} from "./code-cursor";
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
    const adjacentBlock = (direction: -1 | 1) => {
      const { $from } = this.editor.state.selection;
      if ($from.depth < 1) return null;
      const parent = $from.node($from.depth - 1);
      const index = $from.index($from.depth - 1);
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= parent.childCount) return null;
      return { parent, index, target: parent.child(targetIndex) };
    };

    /** Blocks silent cross-type merges into/out of a `comment_block` (visible or hidden). */
    const blockCrossCommentJoin = (direction: -1 | 1): boolean => {
      const { $from, empty } = this.editor.state.selection;
      if (!empty) return false;
      const atEdge =
        direction === -1
          ? $from.parentOffset === 0
          : $from.parentOffset === $from.parent.content.size;
      return atEdge && adjacentBlock(direction)?.target.type.name === this.name;
    };

    const fenced = fencedBlockExitKeymap(this.name, {
      onExit: (tr, blockPos) => {
        tr.setMeta(inlineCommentDisplayKey, { collapse: blockPos });
      },
    });

    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty) return false;
        if ($from.parent.type.name === this.name && $from.parentOffset === 0) {
          return uncommentBlock(this.editor, $from.before(), "start");
        }
        return blockCrossCommentJoin(-1);
      },
      "Alt-Backspace": () => blockCrossCommentJoin(-1),
      "Mod-Backspace": () => blockCrossCommentJoin(-1),
      Delete: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty) return false;
        if (
          $from.parent.type.name === this.name &&
          $from.parentOffset === $from.parent.content.size
        ) {
          return uncommentBlock(this.editor, $from.before(), "end");
        }
        return blockCrossCommentJoin(1);
      },
      "Alt-Delete": () => blockCrossCommentJoin(1),
      "Mod-Delete": () => blockCrossCommentJoin(1),
      ArrowLeft: (ctx) =>
        fenced.ArrowLeft(ctx) ||
        stepAcrossBlockBoundary(this.editor.view, -1, false, { fromFenced: false }),
      ArrowRight: (ctx) =>
        fenced.ArrowRight(ctx) ||
        stepAcrossBlockBoundary(this.editor.view, 1, false, { fromFenced: false }),
      ArrowUp: (ctx) =>
        fenced.ArrowUp(ctx) ||
        stepAcrossBlockBoundary(this.editor.view, -1, true, { fromFenced: false }),
      ArrowDown: (ctx) =>
        fenced.ArrowDown(ctx) ||
        stepAcrossBlockBoundary(this.editor.view, 1, true, { fromFenced: false }),
      "Shift-ArrowLeft": () => extendSelectionIntoCommentBlock(this.editor.view, -1, false),
      "Shift-ArrowRight": () => extendSelectionIntoCommentBlock(this.editor.view, 1, false),
      "Shift-ArrowUp": () => extendSelectionIntoCommentBlock(this.editor.view, -1, true),
      "Shift-ArrowDown": () => extendSelectionIntoCommentBlock(this.editor.view, 1, true),
      Enter: fenced.Enter,
      "Mod-Enter": fenced["Mod-Enter"],
      Escape: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type.name !== this.name) return false;
        const blockPos = $from.before();
        const hiddenComments = getInlineCommentState(state).display === "hidden";
        const target = findAdjacentVisibleBlock($from, 1, hiddenComments);
        const tr = state.tr.setMeta(inlineCommentDisplayKey, { collapse: blockPos });
        if (target) {
          const pos = target.node.isTextblock ? target.pos + 1 : target.pos;
          tr.setSelection(Selection.near(state.doc.resolve(pos), 1));
        } else if (!exitFence(tr)) {
          return false;
        }
        view.dispatch(tr);
        return true;
      },
    };
  },
});
