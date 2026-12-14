import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { InlineCommentNodeView } from "./InlineCommentNodeView";
import { requestInlineCommentAutoFocus, requestInlineCommentReveal } from "./inline-comment-ui";

function inProse(state: EditorState): boolean {
  const { parent } = state.selection.$from;
  return parent.isTextblock && !parent.type.spec.code;
}

export const InlineComment = Node.create({
  name: "inline_comment",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  marks: "",

  addAttributes() {
    return {
      text: {
        default: "",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-comment-text") ?? "",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-comment-text": String(attributes.text ?? ""),
        }),
      },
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
    return [{ tag: "span[data-inline-comment]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-inline-comment": "" })];
  },

  renderText() {
    return "";
  },

  extendNodeSchema(extension) {
    return extension.name === "inline_comment" ? { leafText: () => "" } : {};
  },

  addNodeView() {
    return ReactNodeViewRenderer(InlineCommentNodeView, {
      as: "span",
      stopEvent: ({ event }) =>
        event.target instanceof HTMLElement &&
        Boolean(
          event.target.closest("[data-inline-comment-editable], [data-inline-comment-remove]"),
        ),
      ignoreMutation: () => true,
    });
  },

  addInputRules() {
    const editor = this.editor;
    const type = this.type;
    return (["html", "obsidian"] as const).flatMap((syntax) => {
      const [open, close] = syntax === "html" ? ["<!--", "-->"] : ["%%", "%%"];
      return [
        // A whole comment typed out: `<!-- text -->`.
        new InputRule({
          find: new RegExp(`${open}([\\s\\S]+?)${close}$`),
          handler: ({ state, range, match }) => {
            if (!inProse(state)) return null;
            state.tr.replaceWith(
              range.from,
              range.to,
              type.create({ text: (match[1] ?? "").trim(), syntax }),
            );
            requestInlineCommentReveal(editor);
          },
        }),
        // An opener mid-paragraph opens an empty comment to type in. At the start of a
        // paragraph, CommentBlock's rule comments the paragraph out instead.
        new InputRule({
          find: new RegExp(`${open}\\s$`),
          handler: ({ state, range }) => {
            if (!inProse(state) || range.from === state.selection.$from.start()) return null;
            state.tr.replaceWith(range.from, range.to, type.create({ text: "", syntax }));
            requestInlineCommentReveal(editor);
            requestInlineCommentAutoFocus(editor, range.from);
          },
        }),
      ];
    });
  },
});
