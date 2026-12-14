import { InputRule, Mark, mergeAttributes } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  EMPTY_INLINE_COMMENT_PLACEHOLDER,
  findInlineCommentRun,
  uncommentInlineRange,
} from "./comment-conversion";
import { getInlineCommentUi, requestInlineCommentReveal } from "./inline-comment-ui";

const inlineCommentDisplayKey = new PluginKey("inlineCommentDisplay");

function inProse(state: EditorState): boolean {
  const { parent } = state.selection.$from;
  return parent.isTextblock && !parent.type.spec.code;
}

function activeInlineCommentRun(
  state: EditorState,
): { from: number; to: number; text: string } | null {
  const { $from, $to, empty } = state.selection;
  const run = findInlineCommentRun(state.doc, $from.pos);
  if (!run) return null;
  if ($to.pos > run.to) return null;
  if (!empty) {
    // Only treat a range selection as inside the comment if the whole selection stays within it.
    return $from.pos >= run.from && $to.pos <= run.to ? run : null;
  }
  // Strictly inside the run always counts as active.
  if ($from.pos > run.from && $from.pos < run.to) return run;
  // At an edge (from or to), check whether the active mark at the caret is inline_comment.
  const activeMarks = state.storedMarks ?? $from.marks();
  return activeMarks.some((mark) => mark.type.name === "inline_comment") ? run : null;
}

function collectInlineCommentRuns(
  doc: PMNode,
): Array<{ from: number; to: number; syntax: "html" | "obsidian" }> {
  const runs: Array<{ from: number; to: number; syntax: "html" | "obsidian" }> = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const contentStart = pos + 1;
    let offset = 0;
    let runStart = -1;
    let runEnd = -1;
    let runSyntax: "html" | "obsidian" = "html";

    const flush = () => {
      if (runStart !== -1) {
        runs.push({ from: runStart, to: runEnd, syntax: runSyntax });
        runStart = -1;
        runEnd = -1;
      }
    };

    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      const childFrom = contentStart + offset;
      const childTo = childFrom + child.nodeSize;
      offset += child.nodeSize;
      const mark = child.isText
        ? child.marks.find((m) => m.type.name === "inline_comment")
        : undefined;
      if (mark) {
        const syntax = mark.attrs.syntax === "obsidian" ? "obsidian" : "html";
        if (runStart !== -1 && runSyntax === syntax && runEnd === childFrom) {
          runEnd = childTo;
        } else {
          flush();
          runStart = childFrom;
          runEnd = childTo;
          runSyntax = syntax;
        }
      } else {
        flush();
      }
    }
    flush();
    return false;
  });
  return runs;
}

export const InlineComment = Mark.create({
  name: "inline_comment",
  excludes: "_",
  inclusive: true,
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
    return ["span", mergeAttributes(HTMLAttributes, { "data-inline-comment": "" }), 0];
  },

  addKeyboardShortcuts() {
    const isHidden = () => getInlineCommentUi(this.editor).getSnapshot().display === "hidden";

    return {
      Backspace: () => {
        const { state, view } = this.editor;
        const { selection, doc } = state;
        const { $from, empty } = selection;
        if (!empty) return false;

        // In Hidden / Clean prose mode, never silently delete an invisible inline comment.
        if (isHidden() && $from.parentOffset > 0) {
          const prevRun = findInlineCommentRun(doc, $from.pos - 1);
          if (prevRun && prevRun.to === $from.pos) {
            const tr = state.tr;
            const beforeRunOffset = prevRun.from - $from.start();
            if (beforeRunOffset > 0) {
              tr.delete(prevRun.from - 1, prevRun.from);
              tr.setSelection(TextSelection.create(tr.doc, prevRun.from - 1));
            } else {
              tr.setSelection(TextSelection.create(tr.doc, prevRun.from));
            }
            tr.setStoredMarks([]);
            view.dispatch(tr);
            return true;
          }
          return false;
        }

        const run = activeInlineCommentRun(state);
        if (!run) return false;
        // Empty comment placeholder: Backspace deletes the comment cleanly.
        if (run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          const tr = state.tr.delete(run.from, run.to).setStoredMarks([]);
          view.dispatch(tr);
          return true;
        }
        // Offset 0 of a non-empty inline comment uncomments it back into formatted prose.
        if ($from.pos === run.from) {
          return uncommentInlineRange(this.editor, run.from, run.to);
        }
        return false;
      },

      Delete: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || !isHidden()) return false;
        if ($from.parentOffset >= $from.parent.content.size) return false;
        const nextRun = findInlineCommentRun(state.doc, $from.pos + 1);
        if (nextRun && nextRun.from === $from.pos) {
          const tr = state.tr;
          const afterRunOffset = nextRun.to - $from.start();
          if (afterRunOffset < $from.parent.content.size) {
            tr.delete(nextRun.to, nextRun.to + 1);
            tr.setSelection(TextSelection.create(tr.doc, nextRun.to));
          } else {
            tr.setSelection(TextSelection.create(tr.doc, nextRun.to));
          }
          tr.setStoredMarks([]);
          view.dispatch(tr);
          return true;
        }
        return false;
      },

      ArrowLeft: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || !isHidden() || $from.parentOffset === 0) return false;
        const prevRun = findInlineCommentRun(state.doc, $from.pos - 1);
        if (!prevRun || prevRun.to !== $from.pos) return false;
        const target = Math.max($from.start(), prevRun.from - 1);
        view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, target)).setStoredMarks([]),
        );
        return true;
      },

      ArrowRight: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || !isHidden() || $from.parentOffset >= $from.parent.content.size) return false;
        const nextRun = findInlineCommentRun(state.doc, $from.pos + 1);
        if (!nextRun || nextRun.from !== $from.pos) return false;
        const target = Math.min($from.end(), nextRun.to + 1);
        view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, target)).setStoredMarks([]),
        );
        return true;
      },

      Enter: () => {
        const { state, view } = this.editor;
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, run.to)).setStoredMarks([]),
        );
        return true;
      },

      Escape: () => {
        const { state, view } = this.editor;
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, run.to)).setStoredMarks([]),
        );
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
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
        appendTransaction: (transactions, _oldState, newState) => {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          // Once the writer types real text into an empty inline comment, drop the placeholder ZWS.
          const deletions: Array<{ from: number; to: number }> = [];
          newState.doc.descendants((node, pos) => {
            if (!node.isText || !node.text?.includes(EMPTY_INLINE_COMMENT_PLACEHOLDER)) return true;
            if (!node.marks.some((m) => m.type.name === "inline_comment")) return false;
            if (node.text.length <= 1) return false;
            for (let i = 0; i < node.text.length; i++) {
              if (node.text[i] === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
                deletions.push({ from: pos + i, to: pos + i + 1 });
              }
            }
            return false;
          });
          if (deletions.length === 0) return null;
          const tr = newState.tr;
          for (let i = deletions.length - 1; i >= 0; i--) {
            const { from, to } = deletions[i];
            tr.delete(from, to);
          }
          return tr;
        },
        props: {
          decorations: (state) => {
            const display = controller.getSnapshot().display;
            const active = activeInlineCommentRun(state);
            const decorations: Decoration[] = [];
            for (const run of collectInlineCommentRuns(state.doc)) {
              const expanded =
                display === "expanded" || (active !== null && active.from === run.from);
              decorations.push(
                Decoration.inline(run.from, run.to, {
                  class: "meridian-inline-comment",
                  "data-comment-syntax": run.syntax,
                  "data-expanded": expanded ? "true" : "false",
                }),
              );
            }
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },

  addInputRules() {
    const editor = this.editor;
    const markType = this.type;
    return (["html", "obsidian"] as const).flatMap((syntax) => {
      const [open, close] = syntax === "html" ? ["<!--", "-->"] : ["%%", "%%"];
      return [
        // A whole comment typed out: `<!-- text -->`.
        new InputRule({
          find: new RegExp(`${open}([\\s\\S]+?)${close}$`),
          handler: ({ state, range, match }) => {
            if (!inProse(state)) return null;
            const text = (match[1] ?? "").trim();
            const mark = markType.create({ syntax });
            const value = text.length > 0 ? text : EMPTY_INLINE_COMMENT_PLACEHOLDER;
            state.tr.replaceWith(range.from, range.to, state.schema.text(value, [mark]));
            state.tr.setStoredMarks([]);
            requestInlineCommentReveal(editor);
          },
        }),
        // An opener mid-paragraph opens an empty comment to type in. At the start of a
        // paragraph, CommentBlock's rule comments the paragraph out instead.
        new InputRule({
          find: new RegExp(`${open}\\s$`),
          handler: ({ state, range }) => {
            if (!inProse(state) || range.from === state.selection.$from.start()) return null;
            const mark = markType.create({ syntax });
            state.tr.replaceWith(
              range.from,
              range.to,
              state.schema.text(EMPTY_INLINE_COMMENT_PLACEHOLDER, [mark]),
            );
            state.tr.setSelection(TextSelection.create(state.tr.doc, range.from + 1));
            state.tr.setStoredMarks([mark]);
            requestInlineCommentReveal(editor);
          },
        }),
      ];
    });
  },
});
