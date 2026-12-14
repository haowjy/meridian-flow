import { mergeAttributes, Node } from "@tiptap/core";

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
});
