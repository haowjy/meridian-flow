import { documentNodes, isBodyText } from "@meridian/prosemirror-schema";
import { type Editor, Extension, InputRule, Node as TiptapNode } from "@tiptap/core";
import {
  AllSelection,
  type EditorState,
  NodeSelection,
  Plugin,
  type Selection,
  TextSelection,
  type Transaction,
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

/** Opens the properties form at a new row, inserting the block first when the note has none. */
export function addPropertyToTransaction(tr: Transaction): boolean {
  const frontmatterType = tr.doc.type.schema.nodes.frontmatter;
  if (!frontmatterType) return false;
  if (tr.doc.firstChild?.type !== frontmatterType) tr.insert(0, frontmatterType.create());
  tr.setMeta(frontmatterUiKey, { action: "add" } satisfies FrontmatterUiMeta);
  return true;
}

function addPropertyToEditor(editor: Editor): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  endUndoStep(editor.state);
  const tr = editor.state.tr;
  if (!addPropertyToTransaction(tr)) return false;
  editor.view.dispatch(tr);
  endUndoStep(editor.view.state);
  return true;
}

/**
 * ⌘; and `---` on a note's first line. Its own extension so its priority can put the `---` rule
 * ahead of the divider's without moving the frontmatter node, whose place in the schema keeps its
 * `pre[data-frontmatter]` parse rule ahead of the code block's `pre`.
 */
export const FrontmatterEntry = Extension.create({
  name: "frontmatterEntry",
  priority: 200,

  addKeyboardShortcuts() {
    return { "Mod-;": () => addPropertyToEditor(this.editor) };
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^(?:---|—-)$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          if ($from.depth !== 1 || $from.index(0) !== 0 || !isBodyText($from.parent)) return null;
          state.tr.delete(range.from, range.to);
          if (!addPropertyToTransaction(state.tr)) return null;
        },
      }),
    ];
  },
});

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
