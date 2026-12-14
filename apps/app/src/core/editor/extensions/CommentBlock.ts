import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import { commentBlockOf, uncommentBlock } from "./comment-conversion";
import { requestCommentBlockCollapse, requestInlineCommentReveal } from "./inline-comment-ui";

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
    return {
      Backspace: () => {
        const { $from, empty } = this.editor.state.selection;
        if (!empty || $from.parent.type.name !== this.name || $from.parentOffset !== 0)
          return false;
        return uncommentBlock(this.editor, $from.before());
      },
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
