/**
 * Paste rules for a table `CellSelection` (sits in front of `tableEditing`'s
 * `handlePaste` because `MeridianTable` mounts it before its parent's plugins):
 *
 * - **Grid paste (table cells onto cells):** pasting a multi-cell grid onto a
 *   1×1 cell selection expands into neighbouring cells like Excel (`__insertCells`);
 *   otherwise `prosemirror-tables`' stock handler maps cells onto the selection.
 * - **Non-grid paste on a partial cell range:** replaces only the active cell via
 *   `replaceActiveCell`, leaving the rest of the selected range intact (matching
 *   typing and IME).
 * - **Non-grid paste on a whole-table selection:** empties every cell and lands
 *   the pasted content in the top-left cell in one transaction.
 *
 * Pasted image files carry no slice and enter through `ImageIngressExtension`,
 * which calls `sweepReplaceLanding` below so both doors follow the same rule.
 */

import { Fragment, type Node as PMNode, type Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { __insertCells, __pastedCells, CellSelection, selectedRect } from "@tiptap/pm/tables";
import { Transform } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

import { emptiedCell, replaceActiveCell } from "./table-cell-selection";

const TABLE_SWEEP_PASTE_NAME = "meridianTableSweepPaste";

export function tableSweepPastePlugin(): Plugin {
  return new Plugin({
    key: new PluginKey(TABLE_SWEEP_PASTE_NAME),
    props: {
      handlePaste: (view, _event, slice) => sweepPasteReplace(view, slice),
    },
  });
}

function sweepPasteReplace(view: EditorView, slice: Slice): boolean {
  const { state } = view;
  if (!(state.selection instanceof CellSelection)) return false;
  if (slice.size === 0) return false;
  const pasted = __pastedCells(slice);
  if (pasted) {
    const rect = selectedRect(state);
    // prosemirror-tables' handlePaste clips a pasted grid to the selected rectangle;
    // pasting a multi-cell grid onto a single selected cell should expand like Excel.
    if (rect.map.cellsInRect(rect).length === 1 && (pasted.width > 1 || pasted.height > 1)) {
      __insertCells(state, view.dispatch, rect.tableStart, rect, pasted);
      return true;
    }
    return false;
  }

  const landed = sweepReplaceLanding(state, (cell) => fitIntoCell(cell, slice));
  if (!landed) return false;
  view.dispatch(landed.transaction.scrollIntoView());
  return true;
}

export type SweepLanding = { transaction: Transaction; from: number; to: number };

export function sweepReplaceLanding(
  state: EditorState,
  landing: (cell: PMNode) => Fragment,
): SweepLanding | null {
  if (!(state.selection instanceof CellSelection)) return null;

  const active = replaceActiveCell(state, landing);
  if (active) return active;

  const rect = selectedRect(state);
  const cells = rect.map.cellsInRect(rect);
  const transaction = state.tr;
  let landed: { from: number; to: number } | null = null;

  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const offset = cells[index];
    const cell = rect.table.nodeAt(offset);
    if (!cell) continue;
    const from = rect.tableStart + offset + 1;
    const content = index === 0 ? landing(cell) : emptiedCell(cell);
    transaction.replaceWith(from, from + cell.content.size, content);
    if (index === 0) landed = { from, to: from + content.size };
  }

  if (!landed) return null;
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(landed.to), -1));
  return { transaction, ...landed };
}

function fitIntoCell(cell: PMNode, slice: Slice): Fragment {
  const seed = cell.type.createAndFill();
  if (!seed) return Fragment.empty;
  return new Transform(seed).replace(0, seed.content.size, slice).doc.content;
}
