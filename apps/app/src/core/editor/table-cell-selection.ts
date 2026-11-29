import { Plugin, PluginKey } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

const tableCellSelectionPluginKey = new PluginKey("meridianTableCellSelection");
const SVG_NS = "http://www.w3.org/2000/svg";
const COORD_TOLERANCE = 1.5;
const STROKE_HALF = 1;

const DIRECT_SELECTED_CELL_SELECTOR =
  ":scope > tbody > tr > .selectedCell, :scope > thead > tr > .selectedCell, :scope > tfoot > tr > .selectedCell, :scope > tr > .selectedCell";

const DIRECT_ROWSPAN_SELECTOR =
  ':scope > tbody > tr > [rowspan]:not([rowspan="1"]), :scope > thead > tr > [rowspan]:not([rowspan="1"]), :scope > tfoot > tr > [rowspan]:not([rowspan="1"]), :scope > tr > [rowspan]:not([rowspan="1"])';

type Box = { left: number; right: number; top: number; bottom: number };
type Interval = [number, number];
type Edge = { coord: number; start: number; end: number; side: "start" | "end" };
type Segment = { x1: number; y1: number; x2: number; y2: number };

function mergeIntervals(intervals: readonly Interval[]): Interval[] {
  if (intervals.length === 0) return [];
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const merged: Interval[] = [[sorted[0][0], sorted[0][1]]];
  for (let i = 1; i < sorted.length; i += 1) {
    const [start, end] = sorted[i];
    const last = merged[merged.length - 1];
    if (start <= last[1] + COORD_TOLERANCE) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function subtractIntervals(source: readonly Interval[], remove: readonly Interval[]): Interval[] {
  let current: Interval[] = source.map(([start, end]) => [start, end]);
  for (const [remStart, remEnd] of remove) {
    const next: Interval[] = [];
    for (const [start, end] of current) {
      if (remEnd <= start + COORD_TOLERANCE || remStart >= end - COORD_TOLERANCE) {
        next.push([start, end]);
        continue;
      }
      if (remStart > start + COORD_TOLERANCE) next.push([start, remStart]);
      if (remEnd < end - COORD_TOLERANCE) next.push([remEnd, end]);
    }
    current = next;
  }
  return current.filter(([start, end]) => end - start > COORD_TOLERANCE);
}

function collectExposedAxisSegments(edges: readonly Edge[], horizontal: boolean): Segment[] {
  if (edges.length === 0) return [];
  const sorted = [...edges].sort((a, b) => a.coord - b.coord);
  const segments: Segment[] = [];

  let i = 0;
  while (i < sorted.length) {
    const anchor = sorted[i].coord;
    let sum = 0;
    let count = 0;
    const startSide: Interval[] = [];
    const endSide: Interval[] = [];

    while (i < sorted.length && sorted[i].coord - anchor <= COORD_TOLERANCE) {
      const edge = sorted[i];
      sum += edge.coord;
      count += 1;
      if (edge.side === "start") startSide.push([edge.start, edge.end]);
      else endSide.push([edge.start, edge.end]);
      i += 1;
    }

    const coord = sum / count;
    const mergedStart = mergeIntervals(startSide);
    const mergedEnd = mergeIntervals(endSide);

    for (const [a, b] of subtractIntervals(mergedStart, mergedEnd)) {
      const pos = coord + STROKE_HALF;
      segments.push(
        horizontal ? { x1: a, y1: pos, x2: b, y2: pos } : { x1: pos, y1: a, x2: pos, y2: b },
      );
    }

    for (const [a, b] of subtractIntervals(mergedEnd, mergedStart)) {
      const pos = coord - STROKE_HALF;
      segments.push(
        horizontal ? { x1: a, y1: pos, x2: b, y2: pos } : { x1: pos, y1: a, x2: pos, y2: b },
      );
    }
  }

  return segments;
}

function perimeterPath(boxes: readonly Box[]): string {
  const horizontal: Edge[] = [];
  const vertical: Edge[] = [];

  for (const box of boxes) {
    horizontal.push(
      { coord: box.top, start: box.left, end: box.right, side: "start" },
      { coord: box.bottom, start: box.left, end: box.right, side: "end" },
    );
    vertical.push(
      { coord: box.left, start: box.top, end: box.bottom, side: "start" },
      { coord: box.right, start: box.top, end: box.bottom, side: "end" },
    );
  }

  const segments = [
    ...collectExposedAxisSegments(horizontal, true),
    ...collectExposedAxisSegments(vertical, false),
  ];

  return segments.map(({ x1, y1, x2, y2 }) => `M${x1} ${y1}L${x2} ${y2}`).join("");
}

function selectedTableTarget(
  view: EditorView,
): { wrapper: HTMLElement; table: HTMLTableElement } | null {
  const { selection } = view.state;
  if (!(selection instanceof CellSelection)) return null;
  if (selection.isColSelection() && selection.isRowSelection()) return null;

  const wrapper = view.nodeDOM(selection.$anchorCell.before(-1));
  if (!(wrapper instanceof HTMLElement)) return null;
  const table = wrapper.querySelector(":scope > table");
  if (!(table instanceof HTMLTableElement)) return null;
  return { wrapper, table };
}

export function tableCellSelectionPlugin(): Plugin {
  return new Plugin({
    key: tableCellSelectionPluginKey,
    view(editorView) {
      let overlay: SVGSVGElement | null = null;
      let path: SVGPathElement | null = null;
      let activeWrapper: HTMLElement | null = null;
      let activeTable: HTMLTableElement | null = null;
      let resizeObserver: ResizeObserver | null = null;

      const clear = () => {
        resizeObserver?.disconnect();
        resizeObserver = null;
        overlay?.remove();
        activeWrapper = null;
        activeTable = null;
      };

      const render = () => {
        if (!activeWrapper || !activeTable || !overlay || !path) return;
        const tableRect = activeTable.getBoundingClientRect();
        if (tableRect.width === 0 || tableRect.height === 0) {
          path.setAttribute("d", "");
          return;
        }

        const cells = activeTable.querySelectorAll(DIRECT_SELECTED_CELL_SELECTOR);
        if (cells.length === 0) {
          path.setAttribute("d", "");
          return;
        }

        const boxes: Box[] = [];
        for (const cell of cells) {
          const rect = cell.getBoundingClientRect();
          boxes.push({
            left: rect.left - tableRect.left,
            right: rect.right - tableRect.left,
            top: rect.top - tableRect.top,
            bottom: rect.bottom - tableRect.top,
          });
        }

        const wrapperRect = activeWrapper.getBoundingClientRect();
        overlay.style.left = `${tableRect.left - wrapperRect.left + activeWrapper.scrollLeft}px`;
        overlay.style.top = `${tableRect.top - wrapperRect.top + activeWrapper.scrollTop}px`;
        overlay.style.width = `${tableRect.width}px`;
        overlay.style.height = `${tableRect.height}px`;
        overlay.style.borderBottomRightRadius =
          activeTable.querySelector(DIRECT_ROWSPAN_SELECTOR) !== null ? "0" : "";
        overlay.setAttribute("viewBox", `0 0 ${tableRect.width} ${tableRect.height}`);
        path.setAttribute("d", perimeterPath(boxes));
      };

      const sync = (view: EditorView) => {
        const target = selectedTableTarget(view);
        if (!target) {
          clear();
          return;
        }

        if (!overlay || !path) {
          overlay = document.createElementNS(SVG_NS, "svg");
          overlay.setAttribute("class", "meridian-cell-selection-overlay");
          overlay.setAttribute("aria-hidden", "true");
          path = document.createElementNS(SVG_NS, "path");
          overlay.appendChild(path);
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
        update(view) {
          sync(view);
        },
        destroy() {
          clear();
          overlay = null;
          path = null;
        },
      };
    },
  });
}
