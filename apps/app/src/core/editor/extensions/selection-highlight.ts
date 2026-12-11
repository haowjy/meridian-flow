import { Extension } from "@tiptap/core";
import { AllSelection, type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

const HIGHLIGHT = "meridian-selection";
const key = new PluginKey<DecorationSet>("selection-highlight");

/**
 * The editor paints its own text selection so it hugs the text like a comment highlight; the
 * browser's fills the whole line and is hidden under `data-paints-selection`.
 *
 * Text is painted with the CSS Custom Highlight API, which never touches the DOM: rewrapping
 * text under a drag moves the browser's drag anchor. Pills are left out of the ranges (a
 * highlight would paint inside the pill) and their slots are marked instead. Focus changes
 * update only the highlight: a transaction on focus writes the old selection back over the
 * click that focused the editor.
 */
export const SelectionHighlightExtension = Extension.create({
  name: "selectionHighlight",
  addProseMirrorPlugins() {
    if (typeof CSS === "undefined" || !("highlights" in CSS)) return [];
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => selectedPills(state),
          apply: (tr, prior, _old, state) =>
            tr.selectionSet || tr.docChanged ? selectedPills(state) : prior,
        },
        props: {
          attributes: { "data-paints-selection": "" },
          decorations: (state) => key.getState(state),
        },
        view(view) {
          let ranges: Range[] = [];
          const redraw = (show: boolean) => {
            const highlight = sharedHighlight();
            for (const range of ranges) highlight.delete(range);
            ranges = show ? textRanges(view) : [];
            for (const range of ranges) highlight.add(range);
          };
          const refresh = () => redraw(view.hasFocus());
          view.dom.addEventListener("focus", refresh);
          view.dom.addEventListener("blur", refresh);
          refresh();
          return {
            // Any update can re-render text under the selection (another person's caret, a
            // flash), which leaves the old ranges on removed nodes, so every update redraws.
            update: (_view, prior) => {
              if (prior.selection.empty && view.state.selection.empty && ranges.length === 0)
                return;
              refresh();
            },
            destroy: () => {
              view.dom.removeEventListener("focus", refresh);
              view.dom.removeEventListener("blur", refresh);
              redraw(false);
            },
          };
        },
      }),
    ];
  },
});

function paintedRange(state: EditorState): { from: number; to: number } | null {
  const { selection } = state;
  if (selection.empty) return null;
  if (!(selection instanceof TextSelection || selection instanceof AllSelection)) return null;
  return { from: selection.from, to: selection.to };
}

function pillsIn(state: EditorState, from: number, to: number): number[] {
  const pills: number[] = [];
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.spec.atom && node.isInline && pos >= from && pos + node.nodeSize <= to)
      pills.push(pos);
  });
  return pills;
}

function selectedPills(state: EditorState): DecorationSet {
  const range = paintedRange(state);
  if (!range) return DecorationSet.empty;
  const pills = pillsIn(state, range.from, range.to);
  if (pills.length === 0) return DecorationSet.empty;
  // A selection that is one pill and nothing else has no text beside it to carry the band.
  const alone = range.to - range.from === 1;
  return DecorationSet.create(
    state.doc,
    pills.map((pos) => Decoration.node(pos, pos + 1, { "data-selected": alone ? "alone" : "" })),
  );
}

function textRanges(view: EditorView): Range[] {
  const range = paintedRange(view.state);
  if (!range) return [];
  const ranges: Range[] = [];
  let start = range.from;
  for (const pill of [...pillsIn(view.state, range.from, range.to), range.to]) {
    if (pill > start) {
      const from = view.domAtPos(start);
      const to = view.domAtPos(pill);
      const dom = document.createRange();
      dom.setStart(from.node, from.offset);
      dom.setEnd(to.node, to.offset);
      ranges.push(dom);
    }
    start = pill + 1;
  }
  return ranges;
}

function sharedHighlight(): Highlight {
  let highlight = CSS.highlights.get(HIGHLIGHT);
  if (!highlight) {
    highlight = new Highlight();
    CSS.highlights.set(HIGHLIGHT, highlight);
  }
  return highlight;
}
