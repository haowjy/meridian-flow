import { Plugin } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/** A pill inside a text selection reads as selected: ProseMirror marks only a NodeSelection. */
export function selectedPillsPlugin(nodeName: string): Plugin {
  return new Plugin({
    props: {
      decorations(state) {
        const { from, to, empty } = state.selection;
        if (empty) return null;
        const decorations: Decoration[] = [];
        state.doc.nodesBetween(from, to, (node, pos) => {
          if (node.type.name === nodeName && from <= pos && pos + node.nodeSize <= to)
            decorations.push(Decoration.node(pos, pos + node.nodeSize, { "data-selected": "" }));
        });
        return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
      },
    },
  });
}
