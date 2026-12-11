import { AllSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * The editor paints its own text selection, as one highlight span over the selected text, so
 * it is the same height as a comment highlight; the browser's paints the whole line. A pill
 * inside the selection is marked `data-selected` and its slot paints the same colour.
 */
export function selectionHighlightPlugin(pillName: string): Plugin {
  return new Plugin({
    props: {
      attributes: { "data-paints-selection": "" },
      decorations(state) {
        const { selection } = state;
        if (selection.empty) return null;
        if (!(selection instanceof TextSelection || selection instanceof AllSelection)) return null;
        const { from, to } = selection;
        const decorations = [Decoration.inline(from, to, { class: "meridian-selection" })];
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type.name === pillName && from <= pos && pos + node.nodeSize <= to)
            decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-selected": "" }));
        });
        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}
