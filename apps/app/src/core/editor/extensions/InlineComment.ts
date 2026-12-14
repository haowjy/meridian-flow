import { InputRule, Mark, mergeAttributes } from "@tiptap/core";
import type { Mark as PMMark, Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import {
  EMPTY_INLINE_COMMENT_PLACEHOLDER,
  findInlineCommentRun,
  uncommentInlineRange,
} from "./comment-conversion";
import { getInlineCommentUi, requestInlineCommentReveal } from "./inline-comment-ui";

type InlineCommentPluginMeta =
  | { expand: number }
  | { collapse: number }
  | { clearAll: true }
  | boolean;

const inlineCommentDisplayKey = new PluginKey<ReadonlySet<number>>("inlineCommentDisplay");

function inProse(state: EditorState): boolean {
  const { parent } = state.selection.$from;
  return parent.isTextblock && !parent.type.spec.code;
}

function inlineCommentMarkAt(doc: PMNode, from: number, to: number): PMMark | null {
  let found: PMMark | null = null;
  doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (node.isText) {
      const mark = node.marks.find((m) => m.type.name === "inline_comment");
      if (mark) found = mark;
    }
    return false;
  });
  return found;
}

function activeInlineCommentRun(
  state: EditorState,
): { from: number; to: number; text: string } | null {
  const { $from, $to, empty } = state.selection;
  const run = findInlineCommentRun(state.doc, $from.pos);
  if (!run) return null;
  if ($to.pos > run.to) return null;
  if (!empty) {
    return $from.pos >= run.from && $to.pos <= run.to ? run : null;
  }
  if ($from.pos > run.from && $from.pos < run.to) return run;
  const expanded = inlineCommentDisplayKey.getState(state);
  if (expanded?.has(run.from)) return run;
  const activeMarks = state.storedMarks ?? $from.marks();
  return activeMarks.some((mark) => mark.type.name === "inline_comment") ? run : null;
}

function textblockHasInlineComment(node: PMNode): boolean {
  let found = false;
  node.forEach((child) => {
    if (child.isText && child.marks.some((m) => m.type.name === "inline_comment")) {
      found = true;
    }
  });
  return found;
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

        // In Hidden / Clean prose mode, handle single-char Backspace in ProseMirror whenever the
        // paragraph contains an inline comment so the browser never sweeps across display:none.
        if (isHidden() && $from.parentOffset > 0 && textblockHasInlineComment($from.parent)) {
          const prevRun = findInlineCommentRun(doc, $from.pos - 1);
          const tr = state.tr;
          if (prevRun && prevRun.to === $from.pos) {
            const beforeRunOffset = prevRun.from - $from.start();
            if (beforeRunOffset > 0) {
              tr.delete(prevRun.from - 1, prevRun.from);
              tr.setSelection(TextSelection.create(tr.doc, prevRun.from - 1));
            } else {
              tr.setSelection(TextSelection.create(tr.doc, prevRun.from));
            }
          } else {
            tr.delete($from.pos - 1, $from.pos);
            tr.setSelection(TextSelection.create(tr.doc, $from.pos - 1));
          }
          tr.setStoredMarks([]);
          view.dispatch(tr);
          return true;
        }

        const run = activeInlineCommentRun(state);
        if (!run) return false;
        if (run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          view.dispatch(
            state.tr
              .delete(run.from, run.to)
              .setStoredMarks([])
              .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
          );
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
        if (!textblockHasInlineComment($from.parent)) return false;

        const nextRun = findInlineCommentRun(state.doc, $from.pos + 1);
        const tr = state.tr;
        if (nextRun && nextRun.from === $from.pos) {
          const afterRunOffset = nextRun.to - $from.start();
          if (afterRunOffset < $from.parent.content.size) {
            tr.delete(nextRun.to, nextRun.to + 1);
            tr.setSelection(TextSelection.create(tr.doc, nextRun.to));
          } else {
            tr.setSelection(TextSelection.create(tr.doc, nextRun.to));
          }
        } else {
          tr.delete($from.pos, $from.pos + 1);
          tr.setSelection(TextSelection.create(tr.doc, $from.pos));
        }
        tr.setStoredMarks([]);
        view.dispatch(tr);
        return true;
      },

      ArrowLeft: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || $from.parentOffset === 0) return false;
        if (isHidden()) {
          const prevRun = findInlineCommentRun(state.doc, $from.pos - 1);
          if (!prevRun || prevRun.to !== $from.pos) return false;
          const target = Math.max($from.start(), prevRun.from - 1);
          view.dispatch(
            state.tr.setSelection(TextSelection.create(state.doc, target)).setStoredMarks([]),
          );
          return true;
        }
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        // Stop at offset 0 inside the comment so Backspace can uncomment; a second ArrowLeft exits.
        if ($from.pos === run.from + 1 && run.text !== EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          const mark = inlineCommentMarkAt(state.doc, run.from, run.to);
          if (mark) {
            view.dispatch(
              state.tr
                .setSelection(TextSelection.create(state.doc, run.from))
                .setStoredMarks([mark])
                .setMeta(inlineCommentDisplayKey, { expand: run.from }),
            );
            return true;
          }
        }
        if ($from.pos === run.from) {
          view.dispatch(
            state.tr.setSelection(TextSelection.create(state.doc, run.from)).setStoredMarks([]),
          );
          return true;
        }
        return false;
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
          state.tr
            .setSelection(TextSelection.create(state.doc, run.to))
            .setStoredMarks([])
            .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
        );
        return true;
      },

      Escape: () => {
        const { state, view } = this.editor;
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        view.dispatch(
          state.tr
            .setSelection(TextSelection.create(state.doc, run.to))
            .setStoredMarks([])
            .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
        );
        return true;
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const controller = getInlineCommentUi(editor);
    let downPoint: { x: number; y: number } | null = null;

    return [
      new Plugin<ReadonlySet<number>>({
        key: inlineCommentDisplayKey,
        state: {
          init: () => new Set<number>(),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(inlineCommentDisplayKey) as InlineCommentPluginMeta | undefined;
            if (meta && typeof meta === "object" && "clearAll" in meta) {
              return new Set<number>();
            }
            const next = new Set<number>();
            for (const pos of prev) {
              const mapped = tr.mapping.map(pos);
              const run = findInlineCommentRun(newState.doc, mapped);
              if (run) next.add(run.from);
            }
            if (meta && typeof meta === "object" && "expand" in meta) {
              const run = findInlineCommentRun(newState.doc, meta.expand);
              if (run) next.add(run.from);
            }
            if (meta && typeof meta === "object" && "collapse" in meta) {
              next.delete(meta.collapse);
            }
            return next;
          },
        },
        view: (view) => {
          const unsubscribe = controller.subscribe(() => {
            if (!editor.isDestroyed) {
              const display = controller.getSnapshot().display;
              view.dispatch(
                view.state.tr.setMeta(
                  inlineCommentDisplayKey,
                  display === "collapsed" ? { clearAll: true } : true,
                ),
              );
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
          // Run before TipTap's undoInputRule so Backspace on an empty `<!-- ` deletes the comment.
          handleKeyDown: (view, event) => {
            if (event.key !== "Backspace" || event.metaKey || event.ctrlKey || event.altKey) {
              return false;
            }
            const run = activeInlineCommentRun(view.state);
            if (!run || run.text !== EMPTY_INLINE_COMMENT_PLACEHOLDER) return false;
            view.dispatch(
              view.state.tr
                .delete(run.from, run.to)
                .setStoredMarks([])
                .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
            );
            return true;
          },
          // Clicking anywhere on a pill (including its ::before delimiter) expands it and keeps it open.
          handleDOMEvents: {
            mousedown: (_view, event) => {
              const target = event.target instanceof HTMLElement ? event.target : null;
              if (target?.closest("[data-inline-comment]")) {
                downPoint = { x: event.clientX, y: event.clientY };
              } else {
                downPoint = null;
              }
              return false;
            },
            mouseup: (view, event) => {
              const start = downPoint;
              downPoint = null;
              if (!start) return false;
              if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return false;
              const target = event.target instanceof HTMLElement ? event.target : null;
              const el = target?.closest("[data-inline-comment]");
              if (!(el instanceof HTMLElement)) return false;
              const { doc } = view.state;
              const domPos = view.posAtDOM(el, 0);
              const run = findInlineCommentRun(doc, domPos);
              if (!run) return false;
              const expanded = inlineCommentDisplayKey.getState(view.state);
              if (expanded?.has(run.from)) return false;
              const mark = inlineCommentMarkAt(doc, run.from, run.to);
              if (!mark) return false;
              const caretPos =
                view.state.selection.from > run.from && view.state.selection.from <= run.to
                  ? view.state.selection.from
                  : run.from;
              view.dispatch(
                view.state.tr
                  .setSelection(TextSelection.create(doc, caretPos))
                  .setStoredMarks([mark])
                  .setMeta(inlineCommentDisplayKey, { expand: run.from }),
              );
              return true;
            },
          },
          // Typing the closing delimiter (`-->` or `%%`) inside an active inline comment closes it.
          handleTextInput: (view, from, to, text) => {
            const { state } = view;
            const run = activeInlineCommentRun(state);
            if (!run || from < run.from || to > run.to) return false;
            const mark = inlineCommentMarkAt(state.doc, run.from, run.to);
            if (!mark) return false;
            const closeDelim = mark.attrs.syntax === "obsidian" ? "%%" : "-->";
            const beforeCaret = state.doc.textBetween(run.from, from, "");
            const combined = beforeCaret + text;
            if (!combined.endsWith(closeDelim)) return false;
            const stripLen = closeDelim.length - text.length;
            let deleteFrom = from - stripLen;
            // Also trim a single space immediately before the closing delimiter.
            if (
              deleteFrom > run.from &&
              state.doc.textBetween(deleteFrom - 1, deleteFrom) === " "
            ) {
              deleteFrom -= 1;
            }
            const tr = state.tr;
            if (deleteFrom < to) tr.delete(deleteFrom, to);
            const nextRun = findInlineCommentRun(tr.doc, Math.min(run.from, tr.doc.content.size));
            const exitPos = nextRun ? nextRun.to : Math.min(deleteFrom, tr.doc.content.size);
            tr.setSelection(TextSelection.create(tr.doc, exitPos))
              .setStoredMarks([])
              .setMeta(inlineCommentDisplayKey, { collapse: run.from });
            view.dispatch(tr);
            return true;
          },
          decorations: (state) => {
            const display = controller.getSnapshot().display;
            if (display === "expanded") return DecorationSet.empty;
            const expanded = inlineCommentDisplayKey.getState(state);
            const active = activeInlineCommentRun(state);
            const positions = new Set<number>(expanded ?? []);
            if (active) positions.add(active.from);
            if (positions.size === 0) return DecorationSet.empty;
            const decorations: Decoration[] = [];
            for (const startPos of positions) {
              const run = findInlineCommentRun(state.doc, startPos);
              if (run) {
                decorations.push(
                  Decoration.inline(run.from, run.to, {
                    "data-inline-comment-active": "",
                  }),
                );
              }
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
            state.tr.setMeta(inlineCommentDisplayKey, { expand: range.from });
            requestInlineCommentReveal(editor);
          },
        }),
      ];
    });
  },
});
