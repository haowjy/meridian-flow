import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CommentBlockNodeView } from "./CommentBlockNodeView";
import {
  requestCommentBlockCollapse,
  requestInlineCommentAutoFocus,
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
    return [
      // Start of an empty paragraph: `<!-- ` turns the block into an HTML comment_block
      new InputRule({
        find: /^<!--\s$/,
        handler: ({ state, range }) => {
          const { $from } = state.selection;
          if ($from.parent.type.name !== "paragraph") return null;
          const blockPos = $from.before();
          state.tr.delete(range.from, range.to).setNodeMarkup(blockPos, this.type, {
            ...$from.parent.attrs,
            syntax: "html",
          });
          requestInlineCommentReveal(editor);
          requestInlineCommentAutoFocus(editor, blockPos);
        },
      }),
      // Start of an empty paragraph: `%% ` turns the block into an Obsidian comment_block
      new InputRule({
        find: /^%%\s$/,
        handler: ({ state, range }) => {
          const { $from } = state.selection;
          if ($from.parent.type.name !== "paragraph") return null;
          const blockPos = $from.before();
          state.tr.delete(range.from, range.to).setNodeMarkup(blockPos, this.type, {
            ...$from.parent.attrs,
            syntax: "obsidian",
          });
          requestInlineCommentReveal(editor);
          requestInlineCommentAutoFocus(editor, blockPos);
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { selection, schema } = this.editor.state;
        const { $from, empty } = selection;
        if (!empty || $from.parent.type.name !== this.name) return false;
        if ($from.parentOffset !== 0) return false;
        const blockPos = $from.before();
        const paragraph = schema.nodes.paragraph;
        if (!paragraph) return false;
        const text = $from.parent.textContent;
        const attrs = { ...$from.parent.attrs };
        delete attrs.syntax;
        const chunks = text.split(/\n{2,}/);
        const nodes = chunks.map((chunk, idx) => {
          const paraAttrs = idx === 0 ? attrs : {};
          const lines = chunk.split("\n");
          const children = [];
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i] ?? "";
            if (line.length > 0) children.push(schema.text(line));
            if (i < lines.length - 1 && schema.nodes.hard_break) {
              children.push(schema.nodes.hard_break.create());
            }
          }
          return paragraph.create(paraAttrs, children);
        });
        const tr = this.editor.state.tr.replaceWith(
          blockPos,
          blockPos + $from.parent.nodeSize,
          nodes,
        );
        tr.setSelection(
          TextSelection.near(tr.doc.resolve(Math.min(blockPos + 1, tr.doc.content.size))),
        );
        this.editor.view.dispatch(tr);
        return true;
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
