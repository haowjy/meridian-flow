import { Plugin, PluginKey } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

const tableCellSelectionPluginKey = new PluginKey("meridianTableCellSelection");
const SVG_NS = "http://www.w3.org/2000/svg";

const DIRECT_SELECTED_CELL_SELECTOR =
  ":scope > tbody > tr > .selectedCell, :scope > thead > tr > .selectedCell, :scope > tfoot > tr > .selectedCell, :scope > tr > .selectedCell";

let nextOverlayId = 0;

type Box = { left: number; right: number; top: number; bottom: number };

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
      let clipPath: SVGClipPathElement | null = null;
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
        update(view) {
          sync(view);
        },
        destroy() {
          clear();
          overlay = null;
          clipPath = null;
          path = null;
        },
      };
    },
  });
}
