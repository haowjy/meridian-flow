import { Extension } from "@tiptap/core";
import { AllSelection, type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const key = new PluginKey<DecorationSet>("selection-highlight");

/**
 * The editor paints its own text selection so it hugs the text like a comment highlight; the
 * browser's fills the whole line and is hidden under `data-paints-selection`. An inline
 * decoration also lands on a pill's slot, the node view's outer element, so a pill inside the
 * selection paints with it. CSS hides it while the editor lacks `ProseMirror-focused`: a
 * transaction on focus would write the old selection back over the click that focused it.
 */
export const SelectionHighlightExtension = Extension.create({
  name: "selectionHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => paint(state),
          apply: (tr, prior, _old, state) =>
            tr.selectionSet || tr.docChanged ? paint(state) : prior,
        },
        props: {
          attributes: { "data-paints-selection": "" },
          decorations: (state) => key.getState(state),
        },
      }),
    ];
  },
});

function paint(state: EditorState): DecorationSet {
  const { selection } = state;
  if (selection.empty) return DecorationSet.empty;
  if (!(selection instanceof TextSelection || selection instanceof AllSelection))
    return DecorationSet.empty;
  return DecorationSet.create(state.doc, [
    Decoration.inline(selection.from, selection.to, { class: "meridian-selection" }),
  ]);
}
