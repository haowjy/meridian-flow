import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import { documentNodes } from "@meridian/prosemirror-schema";
import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import {
  extendSelectionIntoCommentBlock,
  fencedBlockExitKeymap,
  findAdjacentVisibleBlock,
  leaveBlock,
  selectBlockTarget,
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
    const isHidden = () => getInlineCommentState(this.editor.state).display === "hidden";

    const collapseOnExit = (tr: import("@tiptap/pm/state").Transaction, blockPos: number) => {
      if (tr.doc.nodeAt(blockPos)?.type.name === this.name) {
        tr.setMeta(inlineCommentDisplayKey, { collapse: blockPos });
      }
    };

    /**
     * Prevents silent cross-type merges with a `comment_block` on Backspace/Delete:
     * - An empty block beside a comment is deleted cleanly.
     * - A seam-only range selection (e.g. Shift+Right into a comment boundary with 0 comment chars)
     *   collapses without merging.
     * - A non-empty block at its edge steps into the comment (visible) or stops (hidden).
     */
    const handleCrossCommentDelete = (direction: -1 | 1): boolean => {
      const { state, view } = this.editor;
      const { $from, $to, empty } = state.selection;
      const hidden = isHidden();

      if (!empty) {
        if ($from.sameParent($to)) return false;
        const seamOnly =
          $from.parentOffset === $from.parent.content.size &&
          $to.parentOffset === 0 &&
          ($from.parent.type.name === this.name || $to.parent.type.name === this.name);
        if (!seamOnly) return false;
        const keepPos = $from.parent.type.name === this.name ? $to.pos : $from.pos;
        view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, keepPos)));
        return true;
      }

      const atEdge =
        direction === -1
          ? $from.parentOffset === 0
          : $from.parentOffset === $from.parent.content.size;
      if (!atEdge) return false;
      const immediate = findAdjacentVisibleBlock($from, direction, false);
      if (immediate?.node.type.name !== this.name) return false;

      if ($from.parent.content.size === 0) {
        const blockFrom = $from.before();
        const blockTo = $from.after();
        const target = findAdjacentVisibleBlock($from, direction, hidden);
        const tr = state.tr.delete(blockFrom, blockTo);
        if (target) {
          const mappedPos = tr.mapping.map(target.pos);
          const mappedNode = tr.doc.nodeAt(mappedPos);
          if (mappedNode) {
            selectBlockTarget(tr, { ...target, pos: mappedPos, node: mappedNode }, direction);
          }
        }
        view.dispatch(tr);
        return true;
      }

      if (hidden) return true;
      return stepAcrossBlockBoundary(view, direction, false, { hiddenComments: false });
    };

    const fenced = fencedBlockExitKeymap(this.name, {
      isHidden,
      onExit: collapseOnExit,
    });

    const step = (direction: -1 | 1, isVertical: boolean) =>
      stepAcrossBlockBoundary(this.editor.view, direction, isVertical, {
        hiddenComments: isHidden(),
        onExit: collapseOnExit,
      });

    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (empty && $from.parent.type.name === this.name && $from.parentOffset === 0) {
          return uncommentBlock(this.editor, $from.before(), "start");
        }
        return handleCrossCommentDelete(-1);
      },
      "Alt-Backspace": () => handleCrossCommentDelete(-1),
      "Mod-Backspace": () => handleCrossCommentDelete(-1),
      Delete: () => {
        const { $from, empty } = this.editor.state.selection;
        if (
          empty &&
          $from.parent.type.name === this.name &&
          $from.parentOffset === $from.parent.content.size
        ) {
          return uncommentBlock(this.editor, $from.before(), "end");
        }
        return handleCrossCommentDelete(1);
      },
      "Alt-Delete": () => handleCrossCommentDelete(1),
      "Mod-Delete": () => handleCrossCommentDelete(1),
      ArrowLeft: () => step(-1, false),
      ArrowRight: () => step(1, false),
      ArrowUp: () => step(-1, true),
      ArrowDown: () => step(1, true),
      "Shift-ArrowLeft": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, false, isHidden()),
      "Shift-ArrowRight": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, false, isHidden()),
      "Shift-ArrowUp": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, true, isHidden()),
      "Shift-ArrowDown": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, true, isHidden()),
      Enter: fenced.Enter,
      "Mod-Enter": fenced["Mod-Enter"],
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
