import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import { type Editor, Extension } from "@tiptap/core";
import { keydownHandler } from "@tiptap/pm/keymap";
import type { Node } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const FIELD_WRITE_META = "source-prefix-field-write";

export type SourcePrefixFold = (node: Node, mappedPrevious: number | null) => number | null;

type FoldRange = { start: number; end: number; decorations: DecorationSet };

const foldKey = new PluginKey<FoldRange | null>("sourcePrefixFold");

export function foldedBody(state: EditorState): string | null {
  const range = foldKey.getState(state);
  return range ? state.doc.textBetween(range.start, range.end) : null;
}

export function foldedBodyStart(state: EditorState): number {
  const range = foldKey.getState(state);
  return range ? range.start - 1 : 0;
}

const startKeys = new Set(["ArrowLeft", "ArrowUp", "Home", "Backspace"]);

const selectBody = keydownHandler({
  "Mod-a": (state, dispatch) => {
    const range = foldKey.getState(state);
    if (!range) return false;
    dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, range.start, range.end)));
    return true;
  },
});

function editsOnlyBody(tr: Transaction, { start }: FoldRange): boolean {
  if (!tr.docChanged || tr.getMeta(FIELD_WRITE_META)) return true;
  if (tr.getMeta(loroSyncKey) === REMOTE_META) return true;
  return tr.steps.every((step) => {
    let allowed = true;
    step.getMap().forEach((from) => {
      if (from < start) allowed = false;
    });
    return allowed;
  });
}

function bodyBoundary(): HTMLElement {
  const span = document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  return span;
}

export const SourcePrefixFoldExtension = Extension.create<{
  fold: () => SourcePrefixFold | null;
}>({
  name: "sourcePrefixFold",
  addOptions: () => ({ fold: () => null }),

  dispatchTransaction({ transaction, next }) {
    const { view } = this.editor;
    const range = foldKey.getState(view.state);
    if (
      range &&
      !editsOnlyBody(transaction, range) &&
      !view.dom.querySelector("[data-fold-prefix]")
    ) {
      // Native select-all and contenteditable replacement can remove even hidden text.
      // When the whole prefix is gone from the DOM, treat the replacement as body text.
      // Bare text at the root loses newlines when ProseMirror parses it; a <pre> without <code>
      // parses empty, so fall back to the raw DOM text in both cases.
      const domText = view.dom.textContent ?? "";
      const body = view.dom.firstElementChild ? transaction.doc.textContent || domText : domText;
      const tr = view.state.tr.insertText(body, range.start, range.end).scrollIntoView();
      const composition = transaction.getMeta("composition");
      if (composition !== undefined) tr.setMeta("composition", composition);
      next(tr.setSelection(TextSelection.create(tr.doc, range.start + body.length)));
      return;
    }
    next(transaction);
  },

  addProseMirrorPlugins() {
    const readFold = this.options.fold;
    function read(
      state: Pick<EditorState, "doc">,
      mappedPrevious: number | null,
    ): FoldRange | null {
      const fold = readFold();
      const node = state.doc.firstChild;
      if (!fold || node?.type.name !== "code_block") return null;
      const length = node.content.size;
      const offset = fold(node, mappedPrevious);
      if (offset === null || !Number.isInteger(offset) || offset <= 0 || offset > length)
        return null;
      const start = offset + 1;
      return {
        start,
        end: length + 1,
        decorations: DecorationSet.create(state.doc, [
          Decoration.inline(
            1,
            start,
            { style: "display: none", "aria-hidden": "true", "data-fold-prefix": "" },
            { inclusiveEnd: false },
          ),
          // Put the native caret after an atomic DOM boundary, not in hidden text.
          // When the body is empty, ProseMirror adds its normal trailing break here.
          Decoration.widget(start, bodyBoundary, { side: -1, key: "source-prefix-body" }),
        ]),
      };
    }

    return [
      new Plugin<FoldRange | null>({
        key: foldKey,
        state: {
          init: (_config, state) => read(state, null),
          apply(tr, previous) {
            if (!tr.docChanged && !tr.getMeta(foldKey)) return previous;
            const mapped = previous
              ? tr.docChanged
                ? Math.max(
                    0,
                    Math.min(
                      tr.doc.firstChild?.content.size ?? 0,
                      tr.mapping.map(previous.start, -1) - 1,
                    ),
                  )
                : previous.start - 1
              : null;
            return read(tr, mapped);
          },
        },
        filterTransaction(tr, state) {
          const range = foldKey.getState(state);
          return !range || editsOnlyBody(tr, range);
        },
        appendTransaction(_trs, _oldState, state) {
          const range = foldKey.getState(state);
          if (!range) return null;
          const { anchor, head } = state.selection;
          const clamp = (pos: number) => Math.min(range.end, Math.max(range.start, pos));
          if (anchor === clamp(anchor) && head === clamp(head)) return null;
          return state.tr.setSelection(TextSelection.create(state.doc, clamp(anchor), clamp(head)));
        },
        props: {
          decorations: (state) => foldKey.getState(state)?.decorations,
          handleKeyDown(view, event) {
            const range = foldKey.getState(view.state);
            if (!range || view.composing || event.isComposing) return false;
            const { selection } = view.state;
            return (
              (selection.empty && selection.head === range.start && startKeys.has(event.key)) ||
              selectBody(view, event)
            );
          },
        },
      }),
    ];
  },

  onCreate() {
    refreshSourcePrefixFold(this.editor);
  },
});

export function refreshSourcePrefixFold(editor: Editor): void {
  if (foldKey.get(editor.state)) editor.view.dispatch(editor.state.tr.setMeta(foldKey, true));
}
