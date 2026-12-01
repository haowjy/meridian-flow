/**
 * The editor owns Tab and Shift-Tab, and never hands them back, except for the
 * one press after an Escape that found nothing to close: the kernel lets that
 * one through to the browser so the keyboard can leave the editor.
 *
 * Tab makes a tab. That is what a writer expects from every editor they have
 * come from, and it is the one thing the browser's own Tab refuses to be: its
 * Tab is a focus move. TipTap's table and list extensions bind the key where
 * they have something to do and REFUSE it everywhere else, and a refusal is a
 * leak — in a heading, in a paragraph, on the first list item, DOM focus lands
 * on the nearest button in the app chrome while the ProseMirror selection
 * stays where it was, and every keystroke after that is discarded in silence.
 *
 * So the rule is `UndoRedoKeymapExtension`'s: ownership that lapses on a
 * refusal is not ownership. Every binding here consumes its key, and the only
 * question is what it does with it, deepest owner first:
 *
 * - in a table, Tab walks cells — a grid has no room for indentation — unless
 *   the caret stands in a list item or a fence INSIDE a cell, where the walk
 *   declines and the deeper owner's rung below answers;
 * - in a code fence, it indents, line-wise when something is selected;
 * - in a list, it nests or lifts the item, refusal included;
 * - anywhere else in prose, it inserts one tab character.
 *
 * Prose tabs reach the wire intact (law 9): a tab mid-line is literal
 * markdown, while a LEADING tab would parse back as an indented code block,
 * so the codec writes that one as `&#x9;` and reads it back as a tab. The
 * round trip is pinned in `packages/markup`'s codec test, which is what makes
 * this key safe to hand a writer.
 *
 * Registering through the kernel — rather than an `addKeyboardShortcuts` at
 * some priority number — is what puts those four cases on one ladder, and
 * what lets a future surface take Tab at `layer` scope while it is open
 * without touching this file.
 */
import { isListed } from "@meridian/prosemirror-schema";
import { type Editor, Extension } from "@tiptap/core";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";

import { getEditorChrome } from "../chrome/ChromeKernelExtension";
import type { KeymapBinding } from "../chrome/keymap";
import { isSourceBlock } from "../objects/object-types";
import { stepCellSelectionTab } from "../table-cell-selection";

const TAB_KEYMAP_NAME = "meridianTabKeymap";

const TAB = "\t";

const OUTDENT = /^(\t| {1,4})/;

function consuming(
  verb: (editor: Editor, ...args: Parameters<KeymapBinding>) => void,
): (editor: Editor) => KeymapBinding {
  return (editor) => (state, dispatch, view) => {
    verb(editor, state, dispatch, view);
    return true;
  };
}

const walking = (
  dir: 1 | -1,
  verb: (editor: Editor) => void,
): ((editor: Editor) => KeymapBinding) => {
  return (editor) => (state, dispatch) => {
    if (stepCellSelectionTab(state, dispatch, dir, editor)) return true;
    if (cellInteriorOwnsIndent(state)) return false;
    verb(editor);
    return true;
  };
};

const nextCell = walking(1, (editor) => {
  if (editor.commands.goToNextCell()) return;
  if (editor.can().addRowAfter()) editor.chain().addRowAfter().goToNextCell().run();
});

const previousCell = walking(-1, (editor) => {
  editor.commands.goToPreviousCell();
});

function cellInteriorOwnsIndent(state: EditorState): boolean {
  const $from = state.selection.$from;
  let cellDepth = 0;
  for (let depth = $from.depth; depth > 0 && cellDepth === 0; depth -= 1) {
    const role = $from.node(depth).type.spec.tableRole;
    if (role === "cell" || role === "header_cell") cellDepth = depth;
  }
  if (cellDepth === 0) return false;
  if (insideListItem(state)) return true;
  for (let depth = $from.depth; depth > cellDepth; depth -= 1) {
    const node = $from.node(depth);
    if (isSourceBlock(node)) return true;
  }
  return false;
}

const indentOrTab = consuming((editor, state, dispatch) => {
  if (insideListItem(state)) {
    editor.commands.indentList();
    return;
  }
  insertTab(state, dispatch);
});

const outdentItem = consuming((editor, state) => {
  if (insideListItem(state)) editor.commands.outdentList();
});

const indentFence = (direction: 1 | -1) =>
  consuming((_editor, state, dispatch) => {
    const transaction = fenceIndentTransaction(state, direction);
    if (transaction) dispatch?.(transaction);
  });

function insertTab(state: EditorState, dispatch: Parameters<KeymapBinding>[1]): void {
  const { selection } = state;
  if (!(selection instanceof TextSelection) || !selection.$from.parent.inlineContent) return;
  dispatch?.(state.tr.insertText(TAB).scrollIntoView());
}

function insideListItem(state: EditorState): boolean {
  const { $from } = state.selection;
  const block = $from.parent.isTextblock ? $from.parent : state.selection.$to.parent;
  return isListed(block.attrs.path);
}

function fenceIndentTransaction(state: EditorState, direction: 1 | -1): Transaction | null {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return null;

  const { $from, $to, empty } = selection;
  if (!$from.sameParent($to) || !isSourceBlock($from.parent)) return null;
  if (direction === 1 && empty) return state.tr.insertText(TAB).scrollIntoView();

  const start = $from.start();
  const text = $from.parent.textContent;
  const transaction = state.tr;

  for (const lineStart of touchedLineStarts(text, $from.pos - start, $to.pos - start).reverse()) {
    const at = start + lineStart;
    if (direction === 1) {
      transaction.insertText(TAB, at);
      continue;
    }
    const indent = OUTDENT.exec(text.slice(lineStart))?.[0].length ?? 0;
    if (indent > 0) transaction.delete(at, at + indent);
  }

  return transaction.docChanged ? transaction.scrollIntoView() : null;
}

function touchedLineStarts(text: string, from: number, to: number): number[] {
  const starts: number[] = [];

  for (let start = from === 0 ? 0 : text.lastIndexOf("\n", from - 1) + 1; start <= to; ) {
    if (start === to && start !== from) break;
    starts.push(start);
    const lineBreak = text.indexOf("\n", start);
    if (lineBreak === -1) break;
    start = lineBreak + 1;
  }

  return starts;
}

export const TabKeymapExtension = Extension.create({
  name: TAB_KEYMAP_NAME,

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey(TAB_KEYMAP_NAME),
        // Registration rides the plugin's view lifetime, like object physics:
        // TipTap's `create` event is a macrotask late, which is long enough
        // for a first Tab to miss it.
        view: () => {
          const chrome = getEditorChrome(editor);
          const releases = [
            chrome?.registerKeymap({
              id: "tab-table",
              scope: "table",
              bindings: { Tab: nextCell(editor), "Shift-Tab": previousCell(editor) },
            }),
            chrome?.registerKeymap({
              id: "tab-fence",
              scope: "block",
              appliesTo: (context) => context.chain.includes("source-block"),
              bindings: { Tab: indentFence(1)(editor), "Shift-Tab": indentFence(-1)(editor) },
            }),
            chrome?.registerKeymap({
              id: "tab-indent",
              scope: "document",
              bindings: { Tab: indentOrTab(editor), "Shift-Tab": outdentItem(editor) },
            }),
          ];
          return {
            destroy() {
              for (const release of releases) release?.();
            },
          };
        },
      }),
    ];
  },
});
