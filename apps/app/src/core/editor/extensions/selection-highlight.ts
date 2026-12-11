import { Extension } from "@tiptap/core";
import { AllSelection, type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

type SelectionHighlight = { focused: boolean; decorations: DecorationSet };

const key = new PluginKey<SelectionHighlight>("selection-highlight");

/**
 * The editor paints its own text selection so it hugs the text like a comment highlight; the
 * browser's fills the whole line and is hidden under `data-paints-selection`. An inline
 * decoration also lands on a pill's slot, the node view's outer element, so a pill inside the
 * selection paints with it. Like the browser's, it shows only while the editor has focus.
 */
export const SelectionHighlightExtension = Extension.create({
  name: "selectionHighlight",
  addProseMirrorPlugins() {
    return [
      new Plugin<SelectionHighlight>({
        key,
        state: {
          init: () => ({ focused: false, decorations: DecorationSet.empty }),
          apply(tr, prior, _old, state) {
            const focused = (tr.getMeta(key) as boolean | undefined) ?? prior.focused;
            if (focused === prior.focused && !tr.selectionSet && !tr.docChanged) return prior;
            return { focused, decorations: paint(state, focused) };
          },
        },
        props: {
          attributes: { "data-paints-selection": "" },
          decorations: (state) => key.getState(state)?.decorations,
          handleDOMEvents: {
            focus: (view) => {
              view.dispatch(view.state.tr.setMeta(key, true));
              return false;
            },
            blur: (view) => {
              view.dispatch(view.state.tr.setMeta(key, false));
              return false;
            },
          },
        },
      }),
    ];
  },
});

function paint(state: EditorState, focused: boolean): DecorationSet {
  const { selection } = state;
  if (!focused || selection.empty) return DecorationSet.empty;
  if (!(selection instanceof TextSelection || selection instanceof AllSelection))
    return DecorationSet.empty;
  return DecorationSet.create(state.doc, [
    Decoration.inline(selection.from, selection.to, { class: "meridian-selection" }),
  ]);
}
