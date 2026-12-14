import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { InlineCommentNodeView } from "./InlineCommentNodeView";
import { requestInlineCommentAutoFocus, requestInlineCommentReveal } from "./inline-comment-ui";

function isInlineTriggerContext(
  state: {
    selection: {
      $from: { parent: { type: { name: string }; isTextblock: boolean }; parentOffset: number };
    };
  },
  matchLength: number,
): boolean {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock) return false;
  if (
    $from.parent.type.name === "code_block" ||
    $from.parent.type.name === "comment_block" ||
    $from.parent.type.name === "frontmatter"
  ) {
    return false;
  }
  // At offset 0 of a paragraph, CommentBlock's block-level trigger owns `<!-- ` / `%% `.
  return $from.parentOffset > matchLength;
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
    return [
      // Complete inline HTML comment: <!-- text -->
      new InputRule({
        find: /<!--([\s\S]+?)-->$/,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.name === "code_block" ||
            $from.parent.type.name === "comment_block" ||
            $from.parent.type.name === "frontmatter"
          ) {
            return null;
          }
          const inner = (match[1] ?? "").trim();
          const node = this.type.create({ text: inner, syntax: "html" });
          state.tr.replaceWith(range.from, range.to, node);
          requestInlineCommentReveal(editor);
        },
      }),
      // Complete inline Obsidian comment: %% text %%
      new InputRule({
        find: /%%([\s\S]+?)%%$/,
        handler: ({ state, range, match }) => {
          const { $from } = state.selection;
          if (
            $from.parent.type.name === "code_block" ||
            $from.parent.type.name === "comment_block" ||
            $from.parent.type.name === "frontmatter"
          ) {
            return null;
          }
          const inner = (match[1] ?? "").trim();
          const node = this.type.create({ text: inner, syntax: "obsidian" });
          state.tr.replaceWith(range.from, range.to, node);
          requestInlineCommentReveal(editor);
        },
      }),
      // Mid-paragraph opener: `<!-- ` creates & focuses an inline HTML comment
      new InputRule({
        find: /<!--\s$/,
        handler: ({ state, range, match }) => {
          if (!isInlineTriggerContext(state, match[0].length)) return null;
          const node = this.type.create({ text: "", syntax: "html" });
          state.tr.replaceWith(range.from, range.to, node);
          requestInlineCommentReveal(editor);
          requestInlineCommentAutoFocus(editor, range.from);
        },
      }),
      // Mid-paragraph opener: `%% ` creates & focuses an inline Obsidian comment
      new InputRule({
        find: /%%\s$/,
        handler: ({ state, range, match }) => {
          if (!isInlineTriggerContext(state, match[0].length)) return null;
          const node = this.type.create({ text: "", syntax: "obsidian" });
          state.tr.replaceWith(range.from, range.to, node);
          requestInlineCommentReveal(editor);
          requestInlineCommentAutoFocus(editor, range.from);
        },
      }),
    ];
  },
});
