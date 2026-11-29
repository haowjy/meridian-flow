import { Plugin, PluginKey } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const tableCellSelectionPluginKey = new PluginKey("meridianTableCellSelection");

const EDGE_TOP = 1;
const EDGE_BOTTOM = 2;
const EDGE_LEFT = 4;
const EDGE_RIGHT = 8;
const CORNER_TL = 16;
const CORNER_TR = 32;
const CORNER_BL = 64;
const CORNER_BR = 128;

export function tableCellSelectionPlugin(): Plugin {
  return new Plugin({
    key: tableCellSelectionPluginKey,
    props: {
      decorations(state) {
        const { selection } = state;
        if (!(selection instanceof CellSelection)) return null;
        if (selection.isColSelection() && selection.isRowSelection()) return null;

        const table = selection.$anchorCell.node(-1);
        const tableStart = selection.$anchorCell.start(-1);
        const map = TableMap.get(table);
        const rect = map.rectBetween(
          selection.$anchorCell.pos - tableStart,
          selection.$headCell.pos - tableStart,
        );
        const selected = new Set(map.cellsInRect(rect));
        const masks = new Map<number, number>();
        let hasRowspan = false;

        for (let row = 0; row < map.height; row += 1) {
          for (let col = 0; col < map.width; col += 1) {
            const index = row * map.width + col;
            const cellPos = map.map[index];
            if (row > 0 && map.map[index - map.width] === cellPos) hasRowspan = true;
            if (!selected.has(cellPos)) continue;

            let mask = masks.get(cellPos) ?? 0;
            if (row === 0 || !selected.has(map.map[index - map.width])) mask |= EDGE_TOP;
            if (row === map.height - 1 || !selected.has(map.map[index + map.width]))
              mask |= EDGE_BOTTOM;
            if (col === 0 || !selected.has(map.map[index - 1])) mask |= EDGE_LEFT;
            if (col === map.width - 1 || !selected.has(map.map[index + 1])) mask |= EDGE_RIGHT;

            if (row === 0 && col === 0) mask |= CORNER_TL;
            if (row === 0 && col === map.width - 1) mask |= CORNER_TR;
            if (row === map.height - 1 && col === 0) mask |= CORNER_BL;
            if (row === map.height - 1 && col === map.width - 1) mask |= CORNER_BR;

            if (mask !== 0) masks.set(cellPos, mask);
          }
        }

        const decorations: Decoration[] = [];
        for (const [cellPos, mask] of masks) {
          const node = table.nodeAt(cellPos);
          if (!node) continue;

          const edges: string[] = [];
          if (mask & EDGE_TOP) edges.push("top");
          if (mask & EDGE_BOTTOM) edges.push("bottom");
          if (mask & EDGE_LEFT) edges.push("left");
          if (mask & EDGE_RIGHT) edges.push("right");
          if (mask & CORNER_TL) edges.push("corner-tl");
          if (mask & CORNER_TR) edges.push("corner-tr");
          if (mask & CORNER_BL) edges.push("corner-bl");
          if (!hasRowspan && mask & CORNER_BR) edges.push("corner-br");

          const from = tableStart + cellPos;
          decorations.push(
            Decoration.node(from, from + node.nodeSize, {
              "data-cell-selection-edges": edges.join(" "),
            }),
          );
        }

        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}
