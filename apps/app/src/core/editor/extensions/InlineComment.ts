import { InputRule, mergeAttributes, Node } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { uncommentInline } from "./comment-conversion";
import { getInlineCommentUi, requestInlineCommentReveal } from "./inline-comment-ui";

const inlineCommentDisplayKey = new PluginKey("inlineCommentDisplay");

function inProse(state: EditorState): boolean {
  const { parent } = state.selection.$from;
  return parent.isTextblock && !parent.type.spec.code;
}

export const InlineComment = Node.create({
  name: "inline_comment",
  group: "inline",
  inline: true,
  content: "text*",
  marks: "",
  code: true,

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
    return [{ tag: "span[data-inline-comment]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-inline-comment": "",
        class: "meridian-inline-comment",
      }),
      0,
    ];
  },

  addKeyboardShortcuts() {
    return {
      Backspace: () => {
        const { selection } = this.editor.state;
        const { $from } = selection;
        if (!selection.empty || $from.parent.type.name !== this.name || $from.parentOffset !== 0) {
          return false;
        }
        return uncommentInline(this.editor, $from.before());
      },
      Enter: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type.name !== this.name) return false;
        const after = Math.min($from.after(), state.doc.content.size);
        view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(after))));
        return true;
      },
      Escape: () => {
        const { state, view } = this.editor;
        const { $from } = state.selection;
        if ($from.parent.type.name !== this.name) return false;
        const after = Math.min($from.after(), state.doc.content.size);
        view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(after))));
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const nodeName = this.name;
    const controller = getInlineCommentUi(editor);
    return [
      new Plugin({
        key: inlineCommentDisplayKey,
        view: (view) => {
          const unsubscribe = controller.subscribe(() => {
            if (!editor.isDestroyed) {
              view.dispatch(view.state.tr.setMeta(inlineCommentDisplayKey, true));
            }
          });
          return { destroy: unsubscribe };
        },
        props: {
          decorations: (state) => {
            const display = controller.getSnapshot().display;
            const { $from, $to } = state.selection;
            const activePos =
              $from.parent.type.name === nodeName &&
              $to.parent.type.name === nodeName &&
              $from.before() === $to.before()
                ? $from.before()
                : -1;
            const decorations: Decoration[] = [];
            state.doc.descendants((node, pos) => {
              if (node.type.name !== nodeName) return true;
              const expanded = display === "expanded" || pos === activePos;
              decorations.push(
                Decoration.node(pos, pos + node.nodeSize, {
                  "data-expanded": expanded ? "true" : "false",
                }),
              );
              return false;
            });
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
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
            const text = (match[1] ?? "").trim();
            state.tr.replaceWith(
              range.from,
              range.to,
              type.create({ syntax }, text ? state.schema.text(text) : null),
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
            state.tr.replaceWith(range.from, range.to, type.create({ syntax }));
            state.tr.setSelection(TextSelection.create(state.tr.doc, range.from + 1));
            requestInlineCommentReveal(editor);
          },
        }),
      ];
    });
  },
});
