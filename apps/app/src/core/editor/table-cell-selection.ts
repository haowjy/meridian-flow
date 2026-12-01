import type { Editor } from "@tiptap/core";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { CellSelection, cellAround, TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { isBindingReread } from "./anchors";
import { getEditorChrome } from "./chrome/ChromeKernelExtension";
import type { KeymapBinding } from "./chrome/keymap";
import { findBlock } from "./loro-points";
import {
  documentEdgeExitTransaction,
  stepBesideObjectTransaction,
} from "./objects/object-selection";

const tableCellSelectionPluginKey = new PluginKey<number | null>("meridianTableCellSelection");
const SVG_NS = "http://www.w3.org/2000/svg";

const DIRECT_SELECTED_CELL_SELECTOR =
  ":scope > tbody > tr > .selectedCell, :scope > thead > tr > .selectedCell, :scope > tfoot > tr > .selectedCell, :scope > tr > .selectedCell";

const ACTIVE_CELL_CLASS = "meridian-active-cell";
const MULTI_CELL_CLASS = "meridian-cell-range-multi";

let nextOverlayId = 0;

type Box = { left: number; right: number; top: number; bottom: number };

type ActiveCellMeta = { activeCellPos: number };

function isPartialCellSelection(selection: EditorState["selection"]): selection is CellSelection {
  return (
    selection instanceof CellSelection &&
    !(selection.isColSelection() && selection.isRowSelection())
  );
}

function selectedRangeGeometry(selection: CellSelection) {
  const table = selection.$anchorCell.node(-1);
  const tablePos = selection.$anchorCell.before(-1);
  const tableStart = selection.$anchorCell.start(-1);
  const map = TableMap.get(table);
  const rect = map.rectBetween(
    selection.$anchorCell.pos - tableStart,
    selection.$headCell.pos - tableStart,
  );
  return { table, tablePos, tableStart, map, rect };
}

function rangeCellsInOrder(
  map: TableMap,
  rect: { left: number; right: number; top: number; bottom: number },
  order: "row" | "col",
): number[] {
  const cells = map.cellsInRect(rect);
  if (order === "row") return cells;
  return [...cells].sort((a, b) => {
    const boxA = map.findCell(a);
    const boxB = map.findCell(b);
    return boxA.left - boxB.left || boxA.top - boxB.top;
  });
}

function cellPosInSelection(selection: CellSelection, pos: number): boolean {
  const { tableStart, map, rect } = selectedRangeGeometry(selection);
  const offset = pos - tableStart;
  return map.cellsInRect(rect).includes(offset);
}

export function activeCellPos(state: EditorState): number | null {
  if (!isPartialCellSelection(state.selection)) return null;
  const stored = tableCellSelectionPluginKey.getState(state);
  if (stored !== null && stored !== undefined && cellPosInSelection(state.selection, stored)) {
    return stored;
  }
  return state.selection.$anchorCell.pos;
}

function activeRange(state: EditorState) {
  const activePos = activeCellPos(state);
  if (activePos === null || !(state.selection instanceof CellSelection)) return null;
  return { activePos, ...selectedRangeGeometry(state.selection) };
}

function cellIdAt(doc: PMNode, pos: number): string | null {
  const id = doc.nodeAt(pos)?.attrs.id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

function findCellPos(doc: PMNode, id: string | null): number | null {
  if (id === null) return null;
  const found = findBlock(doc, id);
  const role = found?.node.type.spec.tableRole;
  return found && (role === "cell" || role === "header_cell") ? found.pos : null;
}

export function emptiedCell(cell: PMNode): Fragment {
  return Fragment.from(cell.type.contentMatch.fillBefore(Fragment.empty, true));
}

export type ActiveCellReplacement = { transaction: Transaction; from: number; to: number };

export function replaceActiveCell(
  state: EditorState,
  content?: string | ((cell: PMNode) => Fragment),
): ActiveCellReplacement | null {
  const cellPos = activeCellPos(state);
  if (cellPos === null) return null;
  const cell = state.doc.nodeAt(cellPos);
  if (!cell) return null;

  if (typeof content === "function") {
    const from = cellPos + 1;
    const fragment = content(cell);
    const transaction = state.tr.replaceWith(from, from + cell.content.size, fragment);
    const to = from + fragment.size;
    transaction.setSelection(TextSelection.near(transaction.doc.resolve(to), -1));
    return { transaction: transaction.scrollIntoView(), from, to };
  }

  const first = cell.firstChild;
  if (cell.childCount === 1 && first && first.type === state.schema.nodes.paragraph) {
    // Replace text inside the existing paragraph when possible so the block keeps its id
    // and subsequent characters typed in the same burst stay in one Undo step.
    const textFrom = cellPos + 2;
    const textTo = textFrom + first.content.size;
    const transaction =
      content !== undefined
        ? state.tr.insertText(content, textFrom, textTo)
        : state.tr.delete(textFrom, textTo);
    const to = textFrom + (content?.length ?? 0);
    transaction.setSelection(TextSelection.create(transaction.doc, to));
    return { transaction: transaction.scrollIntoView(), from: textFrom, to };
  }

  const fragment = emptiedCell(cell);
  const from = cellPos + 1;
  const transaction = state.tr.replaceWith(from, from + cell.content.size, fragment);
  transaction.setSelection(TextSelection.near(transaction.doc.resolve(from), 1));
  if (content !== undefined) transaction.insertText(content);
  const to = from + fragment.size + (content?.length ?? 0);
  return { transaction: transaction.scrollIntoView(), from, to };
}

function activeCellSelectionForDOM(state: EditorState): TextSelection | null {
  const cellPos = activeCellPos(state);
  if (cellPos === null) return null;
  const cell = state.doc.nodeAt(cellPos);
  if (!cell) return null;
  // Place the projected caret at offset 0 of the active cell: when compositionstart
  // clears the cell's text, Chromium's insertion point stays before the trailing <br>
  // instead of landing after it and forcing a composition restart.
  const found = TextSelection.near(state.doc.resolve(cellPos + 1), 1);
  if (found.head <= cellPos || found.head >= cellPos + cell.nodeSize) return null;
  return TextSelection.create(state.doc, found.head);
}

function cycleActiveCellInRange(
  state: EditorState,
  dispatch: Parameters<KeymapBinding>[1],
  order: "row" | "col",
  dir: 1 | -1,
): boolean {
  const range = activeRange(state);
  if (!range) return false;
  const { activePos, tableStart, map, rect } = range;
  const cells = rangeCellsInOrder(map, rect, order);
  if (cells.length <= 1) return false;

  const currentIndex = cells.indexOf(activePos - tableStart);
  const nextIndex = (Math.max(0, currentIndex) + dir + cells.length) % cells.length;
  const nextPos = tableStart + cells[nextIndex];
  dispatch?.(
    state.tr
      .setMeta(tableCellSelectionPluginKey, { activeCellPos: nextPos } satisfies ActiveCellMeta)
      .scrollIntoView(),
  );
  return true;
}

function uniqueTableCells(map: TableMap): number[] {
  const seen = new Set<number>();
  const cells: number[] = [];
  for (const offset of map.map) {
    if (!seen.has(offset)) {
      seen.add(offset);
      cells.push(offset);
    }
  }
  return cells;
}

export function stepCellSelectionTab(
  state: EditorState,
  dispatch: Parameters<KeymapBinding>[1],
  dir: 1 | -1,
  editor: Editor,
): boolean {
  const range = activeRange(state);
  if (!range) return false;
  if (cycleActiveCellInRange(state, dispatch, "row", dir)) return true;

  const { activePos, tableStart, map } = range;
  const allCells = uniqueTableCells(map);
  const index = allCells.indexOf(activePos - tableStart);
  const nextIndex = index + dir;

  if (nextIndex >= 0 && nextIndex < allCells.length) {
    const nextPos = tableStart + allCells[nextIndex];
    dispatch?.(
      state.tr.setSelection(new CellSelection(state.doc.resolve(nextPos))).scrollIntoView(),
    );
    return true;
  }

  if (dir === 1 && dispatch && editor.can().addRowAfter()) {
    editor.commands.addRowAfter();
    const afterState = editor.state;
    const $cell = cellAround(afterState.selection.$head);
    if ($cell) {
      const table = $cell.node(-1);
      const start = $cell.start(-1);
      const nextMap = TableMap.get(table);
      const lastRowFirst = nextMap.map[(nextMap.height - 1) * nextMap.width];
      if (lastRowFirst !== undefined) {
        editor.view.dispatch(
          afterState.tr
            .setSelection(new CellSelection(afterState.doc.resolve(start + lastRowFirst)))
            .scrollIntoView(),
        );
      }
    }
  }
  return true;
}

function moveFromCellSelection(
  state: EditorState,
  dispatch: Parameters<KeymapBinding>[1],
  axis: "horiz" | "vert",
  dir: 1 | -1,
): boolean {
  const range = activeRange(state);
  if (!range) return false;
  const { activePos, tablePos, tableStart, map } = range;
  const currentOffset = activePos - tableStart;
  const nextOffset = map.nextCell(currentOffset, axis, dir);

  if (nextOffset !== null) {
    dispatch?.(
      state.tr
        .setSelection(new CellSelection(state.doc.resolve(tableStart + nextOffset)))
        .scrollIntoView(),
    );
    return true;
  }

  if (axis === "vert") {
    const exit = stepBesideObjectTransaction(state, tablePos, dir);
    if (exit) dispatch?.(exit);
    return true;
  }

  const atCorner =
    dir === -1 ? currentOffset === map.map[0] : currentOffset === map.map[map.map.length - 1];
  if (atCorner) {
    const exit = stepBesideObjectTransaction(state, tablePos, dir);
    if (exit) dispatch?.(exit);
  }
  return true;
}

function atVerticalCellEdge(
  view: EditorView | undefined,
  state: EditorState,
  dir: 1 | -1,
): number | null {
  if (!view || !(state.selection instanceof TextSelection) || !state.selection.empty) return null;
  const { $head } = state.selection;
  for (let depth = $head.depth - 1; depth >= 0; depth -= 1) {
    const parent = $head.node(depth);
    const atBoundary =
      dir < 0 ? $head.index(depth) === 0 : $head.indexAfter(depth) === parent.childCount;
    if (!atBoundary) return null;
    const role = parent.type.spec.tableRole;
    if (role === "cell" || role === "header_cell") {
      return view.endOfTextblock(dir > 0 ? "down" : "up") ? $head.before(depth) : null;
    }
  }
  return null;
}

function leaveFinalOrInitialTableVertically(
  state: EditorState,
  dispatch: Parameters<KeymapBinding>[1],
  view: EditorView | undefined,
  dir: 1 | -1,
): boolean {
  const cellPos = atVerticalCellEdge(view, state, dir);
  if (cellPos === null) return false;
  const $cell = state.doc.resolve(cellPos);
  const table = $cell.node(-1);
  const tablePos = $cell.before(-1);
  const tableStart = $cell.start(-1);
  if (TableMap.get(table).nextCell(cellPos - tableStart, "vert", dir) !== null) return false;

  const exit = documentEdgeExitTransaction(state, tablePos, dir);
  if (!exit) return false;
  dispatch?.(exit);
  return true;
}

function enterFromCellSelection(
  state: EditorState,
  dispatch: Parameters<KeymapBinding>[1],
  dir: 1 | -1,
): boolean {
  const range = activeRange(state);
  if (!range) return false;
  if (cycleActiveCellInRange(state, dispatch, "col", dir)) return true;

  const { activePos, tableStart, map } = range;
  const nextOffset = map.nextCell(activePos - tableStart, "vert", dir);
  if (nextOffset !== null) {
    dispatch?.(
      state.tr
        .setSelection(new CellSelection(state.doc.resolve(tableStart + nextOffset)))
        .scrollIntoView(),
    );
  }
  return true;
}

function editActiveCell(state: EditorState, dispatch: Parameters<KeymapBinding>[1]): boolean {
  const cellPos = activeCellPos(state);
  if (cellPos === null) return false;
  const cell = state.doc.nodeAt(cellPos);
  if (!cell) return false;
  const caret = TextSelection.near(state.doc.resolve(cellPos + cell.nodeSize - 1), -1);
  if (caret.head <= cellPos || caret.head >= cellPos + cell.nodeSize) return false;
  dispatch?.(state.tr.setSelection(TextSelection.create(state.doc, caret.head)).scrollIntoView());
  return true;
}

function uniqueCoords(values: readonly number[]): number[] {
  const sorted = [...values].sort((a, b) => a - b);
  const result: number[] = [];
  for (const value of sorted) {
    if (result.length === 0 || value - result[result.length - 1] > 0.25) {
      result.push(value);
    }
  }
  return result;
}

function perimeterPath(boxes: readonly Box[]): string {
  const xs = uniqueCoords(boxes.flatMap((box) => [box.left, box.right]));
  const ys = uniqueCoords(boxes.flatMap((box) => [box.top, box.bottom]));
  const rows = ys.length - 1;
  const cols = xs.length - 1;
  if (rows <= 0 || cols <= 0) return "";

  const inside: boolean[][] = Array.from({ length: rows }, (_, r) => {
    const my = (ys[r] + ys[r + 1]) / 2;
    return Array.from({ length: cols }, (_, c) => {
      const mx = (xs[c] + xs[c + 1]) / 2;
      return boxes.some(
        (box) => mx >= box.left && mx <= box.right && my >= box.top && my <= box.bottom,
      );
    });
  });

  const parts: string[] = [];

  for (let r = 0; r <= rows; r += 1) {
    let start = -1;
    let runState = 0;
    for (let c = 0; c <= cols; c += 1) {
      const above = c < cols && r > 0 && inside[r - 1][c];
      const below = c < cols && r < rows && inside[r][c];
      const state = above === below ? 0 : above ? 1 : -1;
      if (state !== runState) {
        if (runState !== 0) parts.push(`M${xs[start]} ${ys[r]}H${xs[c]}`);
        start = state !== 0 ? c : -1;
        runState = state;
      }
    }
  }

  for (let c = 0; c <= cols; c += 1) {
    let start = -1;
    let runState = 0;
    for (let r = 0; r <= rows; r += 1) {
      const left = r < rows && c > 0 && inside[r][c - 1];
      const right = r < rows && c < cols && inside[r][c];
      const state = left === right ? 0 : left ? 1 : -1;
      if (state !== runState) {
        if (runState !== 0) parts.push(`M${xs[c]} ${ys[start]}V${ys[r]}`);
        start = state !== 0 ? r : -1;
        runState = state;
      }
    }
  }

  return parts.join("");
}

function selectedTableTarget(
  view: EditorView,
): { wrapper: HTMLElement; table: HTMLTableElement } | null {
  const { selection } = view.state;
  if (!isPartialCellSelection(selection)) return null;

  const wrapper = view.nodeDOM(selection.$anchorCell.before(-1));
  if (!(wrapper instanceof HTMLElement)) return null;
  const table = wrapper.querySelector(":scope > table");
  if (!(table instanceof HTMLTableElement)) return null;
  return { wrapper, table };
}

export function tableCellSelectionPlugin(editor: Editor): Plugin<number | null> {
  return new Plugin<number | null>({
    key: tableCellSelectionPluginKey,

    // Loro remote re-reads emit one replace step spanning the first and last diff, which
    // drops any CellSelection caught inside the span into a cross-cell TextSelection.
    // Restore CellSelection and its active cell by stable cell id instead.
    appendTransaction(transactions, oldState, newState) {
      if (!(oldState.selection instanceof CellSelection)) return null;
      if (!transactions.some(isBindingReread)) return null;

      const anchorId = cellIdAt(oldState.doc, oldState.selection.$anchorCell.pos);
      const headId = cellIdAt(oldState.doc, oldState.selection.$headCell.pos);
      const prevActivePos = activeCellPos(oldState);
      const activeId = prevActivePos !== null ? cellIdAt(oldState.doc, prevActivePos) : null;

      const anchorPos = findCellPos(newState.doc, anchorId);
      const headPos = findCellPos(newState.doc, headId);
      if (anchorPos !== null && headPos !== null) {
        const $anchor = newState.doc.resolve(anchorPos);
        const $head = newState.doc.resolve(headPos);
        if ($anchor.before(-1) === $head.before(-1)) {
          const restored = CellSelection.create(newState.doc, anchorPos, headPos);
          const activePos = findCellPos(newState.doc, activeId);
          const nextActive =
            activePos !== null && cellPosInSelection(restored, activePos) ? activePos : anchorPos;
          const unchanged =
            newState.selection instanceof CellSelection &&
            newState.selection.$anchorCell.pos === restored.$anchorCell.pos &&
            newState.selection.$headCell.pos === restored.$headCell.pos &&
            (!isPartialCellSelection(restored) || activeCellPos(newState) === nextActive);
          if (unchanged) return null;
          const tr = newState.tr.setSelection(restored).setMeta("addToHistory", false);
          if (isPartialCellSelection(restored)) {
            tr.setMeta(tableCellSelectionPluginKey, {
              activeCellPos: nextActive,
            } satisfies ActiveCellMeta);
          }
          return tr;
        }
      }

      if (!newState.selection.empty && !(newState.selection instanceof CellSelection)) {
        return newState.tr
          .setSelection(Selection.near(newState.selection.$from))
          .setMeta("addToHistory", false);
      }
      return null;
    },

    state: {
      init: (_, state) =>
        isPartialCellSelection(state.selection) ? state.selection.$anchorCell.pos : null,
      apply(tr, prev, oldState, newState) {
        if (!isPartialCellSelection(newState.selection)) return null;
        const meta = tr.getMeta(tableCellSelectionPluginKey) as ActiveCellMeta | undefined;
        if (meta && cellPosInSelection(newState.selection, meta.activeCellPos)) {
          return meta.activeCellPos;
        }
        if (
          prev !== null &&
          isPartialCellSelection(oldState.selection) &&
          tr.mapping.map(oldState.selection.$anchorCell.pos) === newState.selection.$anchorCell.pos
        ) {
          const mapped = tr.mapping.map(prev);
          if (cellPosInSelection(newState.selection, mapped)) return mapped;
        }
        return newState.selection.$anchorCell.pos;
      },
    },

    props: {
      decorations(state) {
        if (!isPartialCellSelection(state.selection)) return null;
        const active = activeCellPos(state);
        if (active === null) return null;
        const cell = state.doc.nodeAt(active);
        if (!cell) return null;
        const { map, rect } = selectedRangeGeometry(state.selection);
        const multi = map.cellsInRect(rect).length > 1;
        return DecorationSet.create(state.doc, [
          Decoration.node(active, active + cell.nodeSize, {
            class: multi ? `${ACTIVE_CELL_CLASS} ${MULTI_CELL_CLASS}` : ACTIVE_CELL_CLASS,
          }),
        ]);
      },

      selectionForDOM: (view) => (view.editable ? activeCellSelectionForDOM(view.state) : null),

      handleTextInput(view, _from, _to, text) {
        if (!isPartialCellSelection(view.state.selection)) return false;
        const replaced = replaceActiveCell(view.state, text);
        if (!replaced) return false;
        view.dispatch(replaced.transaction);
        return true;
      },

      handleDOMEvents: {
        compositionstart(view) {
          if (!view.editable || !isPartialCellSelection(view.state.selection)) return false;
          // Empty only the active cell before ProseMirror's compositionstart runs,
          // which would otherwise delete every selected cell in the range.
          const replaced = replaceActiveCell(view.state);
          if (replaced) view.dispatch(replaced.transaction);
          return false;
        },
      },
    },

    view(editorView) {
      let overlay: SVGSVGElement | null = null;
      let clipPath: SVGClipPathElement | null = null;
      let path: SVGPathElement | null = null;
      let activeWrapper: HTMLElement | null = null;
      let activeTable: HTMLTableElement | null = null;
      let resizeObserver: ResizeObserver | null = null;

      const releaseKeymap = getEditorChrome(editor)?.registerKeymap({
        id: "table-cells",
        scope: "table",
        bindings: {
          ArrowLeft: (state, dispatch) => moveFromCellSelection(state, dispatch, "horiz", -1),
          ArrowRight: (state, dispatch) => moveFromCellSelection(state, dispatch, "horiz", 1),
          ArrowUp: (state, dispatch, view) =>
            moveFromCellSelection(state, dispatch, "vert", -1) ||
            leaveFinalOrInitialTableVertically(state, dispatch, view, -1),
          ArrowDown: (state, dispatch, view) =>
            moveFromCellSelection(state, dispatch, "vert", 1) ||
            leaveFinalOrInitialTableVertically(state, dispatch, view, 1),
          Enter: (state, dispatch) => enterFromCellSelection(state, dispatch, 1),
          "Shift-Enter": (state, dispatch) => enterFromCellSelection(state, dispatch, -1),
          F2: editActiveCell,
        },
      });

      const clear = () => {
        resizeObserver?.disconnect();
        resizeObserver = null;
        overlay?.remove();
        activeWrapper = null;
        activeTable = null;
      };

      const render = () => {
        if (!activeWrapper || !activeTable || !overlay || !clipPath || !path) return;
        const tableRect = activeTable.getBoundingClientRect();
        if (tableRect.width === 0 || tableRect.height === 0) {
          path.setAttribute("d", "");
          clipPath.replaceChildren();
          return;
        }

        const cells = activeTable.querySelectorAll(DIRECT_SELECTED_CELL_SELECTOR);
        if (cells.length === 0) {
          path.setAttribute("d", "");
          clipPath.replaceChildren();
          return;
        }

        const boxes: Box[] = [];
        const clipRects: SVGRectElement[] = [];
        for (const cell of cells) {
          const rect = cell.getBoundingClientRect();
          const left = Math.max(0, rect.left - tableRect.left - 1);
          const right = rect.right - tableRect.left;
          const top = Math.max(0, rect.top - tableRect.top - 1);
          const bottom = rect.bottom - tableRect.top;
          boxes.push({ left, right, top, bottom });

          const clipRect = document.createElementNS(SVG_NS, "rect");
          clipRect.setAttribute("x", String(left));
          clipRect.setAttribute("y", String(top));
          clipRect.setAttribute("width", String(Math.max(0, right - left)));
          clipRect.setAttribute("height", String(Math.max(0, bottom - top)));
          clipRects.push(clipRect);
        }

        const wrapperRect = activeWrapper.getBoundingClientRect();
        overlay.style.left = `${tableRect.left - wrapperRect.left + activeWrapper.scrollLeft}px`;
        overlay.style.top = `${tableRect.top - wrapperRect.top + activeWrapper.scrollTop}px`;
        overlay.style.width = `${tableRect.width}px`;
        overlay.style.height = `${tableRect.height}px`;
        overlay.style.borderRadius = getComputedStyle(activeTable).borderRadius;
        overlay.setAttribute("viewBox", `0 0 ${tableRect.width} ${tableRect.height}`);
        clipPath.replaceChildren(...clipRects);
        path.setAttribute("d", perimeterPath(boxes));
      };

      const sync = (view: EditorView) => {
        const target = selectedTableTarget(view);
        if (!target) {
          clear();
          return;
        }

        if (!overlay || !clipPath || !path) {
          nextOverlayId += 1;
          const clipId = `meridian-cell-selection-clip-${nextOverlayId}`;
          overlay = document.createElementNS(SVG_NS, "svg");
          overlay.setAttribute("class", "meridian-cell-selection-overlay");
          overlay.setAttribute("aria-hidden", "true");
          const defs = document.createElementNS(SVG_NS, "defs");
          clipPath = document.createElementNS(SVG_NS, "clipPath");
          clipPath.setAttribute("id", clipId);
          defs.appendChild(clipPath);
          path = document.createElementNS(SVG_NS, "path");
          path.setAttribute("clip-path", `url(#${clipId})`);
          overlay.append(defs, path);
        }

        if (target.wrapper !== activeWrapper || target.table !== activeTable) {
          resizeObserver?.disconnect();
          activeWrapper = target.wrapper;
          activeTable = target.table;
          activeWrapper.appendChild(overlay);
          if (typeof ResizeObserver !== "undefined") {
            resizeObserver = new ResizeObserver(render);
            resizeObserver.observe(activeTable);
            resizeObserver.observe(activeWrapper);
          }
        } else if (overlay.parentNode !== activeWrapper) {
          activeWrapper.appendChild(overlay);
        }

        render();
      };

      sync(editorView);

      return {
        update(view, prevState) {
          if (
            view.state.doc === prevState.doc &&
            view.state.selection.eq(prevState.selection) &&
            tableCellSelectionPluginKey.getState(view.state) ===
              tableCellSelectionPluginKey.getState(prevState)
          ) {
            return;
          }
          sync(view);
        },
        destroy() {
          releaseKeymap?.();
          clear();
          overlay = null;
          clipPath = null;
          path = null;
        },
      };
    },
  });
}
