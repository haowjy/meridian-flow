import { documentNodes } from "@meridian/prosemirror-schema";
import { type Editor, InputRule, Node as TiptapNode } from "@tiptap/core";
import {
  AllSelection,
  type EditorState,
  NodeSelection,
  Plugin,
  type Selection,
  TextSelection,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { endUndoStep } from "@/core/editor/editor-history";
import { FrontmatterNodeView } from "./FrontmatterNodeView";
import {
  type FrontmatterUiMeta,
  type FrontmatterUiState,
  frontmatterUiKey,
} from "./frontmatter-ui";

const { attrs: _attrs, ...structure } = documentNodes.frontmatter;
const metadataAttrs = Object.fromEntries(
  Object.entries(documentNodes.frontmatter.attrs)
    .filter(([name]) => name !== "id")
    .map(([name, attr]) => [name, { ...attr, rendered: false }]),
);

function isAtStartOfFirstBodyBlock(
  state: EditorState,
  view: EditorView,
  direction: "up" | "left",
): boolean {
  const first = state.doc.firstChild;
  if (first?.type.name !== "frontmatter") return false;
  const { selection } = state;
  const afterFrontmatter = first.nodeSize;
  if (selection instanceof NodeSelection) return selection.from === afterFrontmatter;
  if (!selection.empty) return false;
  const { $head } = selection;
  if ($head.pos < afterFrontmatter || $head.index(0) !== 1) return false;
  for (let depth = 1; depth < $head.depth; depth++) {
    if ($head.index(depth) !== 0) return false;
  }
  if ($head.parentOffset === 0) return true;
  return direction === "up" && view.endOfTextblock("up");
}

export function addPropertyToEditor(editor: Editor | null): boolean {
  if (!editor || editor.isDestroyed || !editor.isEditable) return false;
  const { state, view } = editor;
  const first = state.doc.firstChild;
  if (first?.type.name === "frontmatter") {
    view.dispatch(
      state.tr
        .setMeta(frontmatterUiKey, { action: "add" } satisfies FrontmatterUiMeta)
        .setMeta("addToHistory", false),
    );
    return true;
  }
  const frontmatterType = state.schema.nodes.frontmatter;
  if (!frontmatterType) return false;
  endUndoStep(state);
  const tr = state.tr
    .insert(0, frontmatterType.create())
    .setMeta(frontmatterUiKey, { action: "add" } satisfies FrontmatterUiMeta);
  view.dispatch(tr);
  endUndoStep(view.state);
  return true;
}

/** `---` on a note's first line opens properties; anywhere else the divider rule takes it. */
export function firstLinePropertiesRule(): InputRule {
  return new InputRule({
    find: /^(?:---|—-)$/,
    handler: ({ state, range }) => {
      const { doc, schema, tr } = state;
      const $from = doc.resolve(range.from);
      const frontmatterType = schema.nodes.frontmatter;
      if (
        !frontmatterType ||
        $from.depth !== 1 ||
        $from.index(0) !== 0 ||
        $from.parent.type.name !== "paragraph" ||
        $from.parent.attrs.level != null
      ) {
        return null;
      }
      tr.delete(range.from, range.to)
        .insert(0, frontmatterType.create())
        .setMeta(frontmatterUiKey, { action: "add" } satisfies FrontmatterUiMeta);
    },
  });
}

export const Frontmatter = TiptapNode.create<{ projectId?: string }>({
  name: "frontmatter",
  ...structure,

  addOptions() {
    return { projectId: undefined };
  },

  addAttributes: () => metadataAttrs,

  parseHTML: () => [{ tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],

  renderHTML: ({ HTMLAttributes }) => ["pre", { ...HTMLAttributes, "data-frontmatter": "" }, 0],

  addKeyboardShortcuts() {
    const enterProperties = (direction: "up" | "left") => () => {
      const { state, view } = this.editor;
      if (!isAtStartOfFirstBodyBlock(state, view, direction)) return false;
      view.dispatch(
        state.tr
          .setMeta(frontmatterUiKey, { action: "open" } satisfies FrontmatterUiMeta)
          .setMeta("addToHistory", false),
      );
      return true;
    };

    return {
      ArrowUp: enterProperties("up"),
      ArrowLeft: enterProperties("left"),
      "Mod-;": () => addPropertyToEditor(this.editor),
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(FrontmatterNodeView, {
      stopEvent: () => true,
      ignoreMutation: () => true,
    });
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<FrontmatterUiState>({
        key: frontmatterUiKey,
        state: {
          init: () => ({ token: 0, action: null }),
          apply(tr, prev) {
            const meta = tr.getMeta(frontmatterUiKey) as FrontmatterUiMeta | undefined;
            if (!meta) return prev;
            return { token: prev.token + 1, action: meta.action };
          },
        },
        appendTransaction(_transactions, _oldState, newState) {
          const first = newState.doc.firstChild;
          if (first?.type.name !== "frontmatter") return null;
          const after = first.nodeSize;
          if (after >= newState.doc.content.size) return null;
          const { selection } = newState;
          if (selection.from >= after) return null;

          // Keep every selection (GapCursor, NodeSelection, TextSelection, AllSelection)
          // out of the hidden frontmatter text so typing never edits raw YAML.
          const bodyStart = TextSelection.near(newState.doc.resolve(after), 1);
          if (bodyStart.from < after) return null;

          let nextSelection: Selection;
          if (selection instanceof AllSelection) {
            const bodyEnd = TextSelection.atEnd(newState.doc);
            nextSelection = TextSelection.between(bodyStart.$from, bodyEnd.$to);
          } else if (selection.empty || selection.to <= after) {
            nextSelection = bodyStart;
          } else if (selection.anchor < after) {
            nextSelection = TextSelection.between(bodyStart.$from, selection.$head);
          } else {
            nextSelection = TextSelection.between(selection.$anchor, bodyStart.$from);
          }

          return newState.tr.setSelection(nextSelection).setMeta("addToHistory", false);
        },
      }),
    ];
  },
});
