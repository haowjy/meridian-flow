import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const draftKey = new PluginKey<DecorationSet>("comment-draft-highlight");

/** Keeps the passage a new comment is about highlighted while its box has focus; drawn only, never written. */
export function showCommentDraftHighlight(editor: Editor, from: number, to: number): () => void {
  editor.registerPlugin(
    new Plugin({
      key: draftKey,
      state: {
        init: (_, state) =>
          DecorationSet.create(state.doc, [
            Decoration.inline(from, to, { class: "meridian-comment-draft" }),
          ]),
        apply: (tr, prior) => prior.map(tr.mapping, tr.doc),
      },
      props: { decorations: (state) => draftKey.getState(state) },
    }),
  );
  return () => {
    if (!editor.isDestroyed) editor.unregisterPlugin(draftKey);
  };
}
