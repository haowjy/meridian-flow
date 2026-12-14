import type { Editor } from "@tiptap/core";
import { Plugin, type PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * Keeps `from`–`to` painted with `className` while focus is elsewhere (a comment box, a context
 * menu), until the returned cleanup runs. Drawn only, never written.
 */
export function highlightRange(
  editor: Editor,
  key: PluginKey<DecorationSet>,
  from: number,
  to: number,
  className: string,
): () => void {
  editor.registerPlugin(
    new Plugin({
      key,
      state: {
        init: (_, state) =>
          DecorationSet.create(state.doc, [Decoration.inline(from, to, { class: className })]),
        apply: (tr, prior) => prior.map(tr.mapping, tr.doc),
      },
      props: { decorations: (state) => key.getState(state) },
    }),
  );
  return () => {
    if (!editor.isDestroyed) editor.unregisterPlugin(key);
  };
}
