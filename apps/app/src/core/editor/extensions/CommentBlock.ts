import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import { commentBlockOf, uncommentBlock } from "./comment-conversion";
import {
  getInlineCommentUi,
  requestCommentBlockCollapse,
  requestInlineCommentReveal,
} from "./inline-comment-ui";

export const CommentBlock = Node.create({
  name: "comment_block",
  group: "block",
  content: "text*",
  marks: "",
  code: true,
  defining: true,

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
            requestInlineCommentReveal(editor);
          },
        }),
    );
  },

  addKeyboardShortcuts() {
    const isHidden = () => getInlineCommentUi(this.editor).getSnapshot().display === "hidden";

    const adjacentBlock = (direction: -1 | 1) => {
      const { $from } = this.editor.state.selection;
      if ($from.depth < 1) return null;
      const parent = $from.node($from.depth - 1);
      const index = $from.index($from.depth - 1);
      const targetIndex = index + direction;
      if (targetIndex < 0 || targetIndex >= parent.childCount) return null;
      return { parent, index, target: parent.child(targetIndex) };
    };

    const jumpPastHiddenCommentBlocks = (direction: -1 | 1): boolean => {
      if (!isHidden()) return false;
      const { state, view } = this.editor;
      const { $from, empty } = state.selection;
      if (!empty || $from.depth < 1) return false;
      if (direction === -1 && $from.parentOffset !== 0) return false;
      if (direction === 1 && $from.parentOffset !== $from.parent.content.size) return false;
      const adj = adjacentBlock(direction);
      if (!adj || adj.target.type.name !== this.name) return false;

      // Skip all contiguous hidden comment blocks to the next visible block, if any.
      let pos = direction === -1 ? $from.before() : $from.after();
      let idx = adj.index + direction;
      while (idx >= 0 && idx < adj.parent.childCount) {
        const sibling = adj.parent.child(idx);
        if (sibling.type.name !== this.name) {
          const targetPos = direction === -1 ? pos - 1 : pos + 1;
          const clamped = Math.max(0, Math.min(state.doc.content.size, targetPos));
          view.dispatch(
            state.tr.setSelection(TextSelection.near(state.doc.resolve(clamped), direction)),
          );
          return true;
        }
        pos += direction * sibling.nodeSize;
        idx += direction;
      }
      return true;
    };

    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty) return false;
        if ($from.parent.type.name === this.name && $from.parentOffset === 0) {
          return uncommentBlock(this.editor, $from.before());
        }
        // In Hidden / Clean prose mode, never merge a visible paragraph into an invisible comment block.
        if (
          isHidden() &&
          $from.parentOffset === 0 &&
          adjacentBlock(-1)?.target.type.name === this.name
        ) {
          return true;
        }
        return false;
      },
      Delete: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || !isHidden()) return false;
        if (
          $from.parentOffset === $from.parent.content.size &&
          adjacentBlock(1)?.target.type.name === this.name
        ) {
          return true;
        }
        return false;
      },
      ArrowLeft: () => jumpPastHiddenCommentBlocks(-1),
      ArrowRight: () => jumpPastHiddenCommentBlocks(1),
      "Mod-Enter": () => {
        const { selection, schema } = this.editor.state;
        const { $from } = selection;
        if ($from.parent.type.name !== this.name) return false;
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return false;
        const afterPos = $from.after();
        const tr = this.editor.state.tr.insert(afterPos, paragraph.create());
        tr.setSelection(TextSelection.near(tr.doc.resolve(afterPos + 1)));
        this.editor.view.dispatch(tr);
        return true;
      },
      Escape: () => {
        const { selection, doc } = this.editor.state;
        const { $from } = selection;
        if ($from.parent.type.name !== this.name) return false;
        const blockPos = $from.before();
        const afterPos = Math.min($from.after(), doc.content.size);
        requestCommentBlockCollapse(this.editor, blockPos);
        const tr = this.editor.state.tr.setSelection(TextSelection.near(doc.resolve(afterPos)));
        this.editor.view.dispatch(tr);
        return true;
      },
    };
  },
});
