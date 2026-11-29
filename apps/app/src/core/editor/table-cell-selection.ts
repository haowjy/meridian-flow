import { Plugin, PluginKey } from "@tiptap/pm/state";
import { CellSelection, TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const tableCellSelectionPluginKey = new PluginKey("meridianTableCellSelection");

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

        const decorations: Decoration[] = [];
        for (const cellPos of map.cellsInRect(rect)) {
          const node = table.nodeAt(cellPos);
          if (!node) continue;

          const cell = map.findCell(cellPos);
          const edges: string[] = [];
          const isTop = cell.top === rect.top;
          const isBottom = cell.bottom === rect.bottom;
          const isLeft = cell.left === rect.left;
          const isRight = cell.right === rect.right;

          if (isTop) edges.push("top");
          if (isBottom) edges.push("bottom");
          if (isLeft) edges.push("left");
          if (isRight) edges.push("right");
          if (edges.length === 0) continue;

          if (isTop && isLeft && cell.top === 0 && cell.left === 0) edges.push("corner-tl");
          if (isTop && isRight && cell.top === 0 && cell.right === map.width)
            edges.push("corner-tr");
          if (isBottom && isLeft && cell.bottom === map.height && cell.left === 0)
            edges.push("corner-bl");
          if (isBottom && isRight && cell.bottom === map.height && cell.right === map.width)
            edges.push("corner-br");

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
