/**
 * Paste over a swept rectangle of cells is a replace of the sweep.
 *
 * prosemirror-tables' own `handlePaste` fans a non-table clipboard into every
 * swept cell (`clipCells` repeats it to fill the rectangle). Meridian's rule
 * is the one paste means everywhere else: the sweep is a selection, and paste
 * replaces the selection — the swept cells are emptied and the clipboard lands
 * whole in the active cell (or the top-left cell on a whole-table sweep), in one transaction so one undo takes
 * all of it back. The single exception is prosemirror-tables' own, kept
 * deliberately: table content over a sweep stays the rectangle overwrite,
 * because cells map onto cells. This plugin declines that case and the stock
 * handler behind it answers.
 *
 * A plugin rather than an editor prop so its `handlePaste` sits in front of
 * `tableEditing`'s on the same ladder: `MeridianTable` mounts it before its
 * parent's plugins.
 *
 * A pasted image FILE never reaches this ladder: it carries no slice, so
 * `ImageIngressExtension` claims it at the clipboard. That door still lands
 * through `sweepReplaceLanding` below, so what "paste replaces a sweep" means
 * is decided here once, whichever kind of clipboard arrives.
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

import { activeCellPos, emptiedCell } from "./table-cell-selection";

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

  const rect = selectedRect(state);
  const cells = rect.map.cellsInRect(rect);
  const active = activeCellPos(state);
  const targetOffset =
    active !== null && cells.includes(active - rect.tableStart)
      ? active - rect.tableStart
      : cells[0];
  const transaction = state.tr;
  let landed: { from: number; to: number } | null = null;

  for (let index = cells.length - 1; index >= 0; index -= 1) {
    const offset = cells[index];
    const cell = rect.table.nodeAt(offset);
    if (!cell) continue;
    const from = rect.tableStart + offset + 1;
    const isTarget = offset === targetOffset;
    const content = isTarget ? landing(cell) : emptiedCell(cell);
    const delta = content.size - cell.content.size;
    transaction.replaceWith(from, from + cell.content.size, content);
    if (isTarget) landed = { from, to: from + content.size };
    else if (landed) landed = { from: landed.from + delta, to: landed.to + delta };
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
