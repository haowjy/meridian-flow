import { classifyDocumentKind } from "@meridian/contracts/address";
import type { TreeDirectory, TreeView } from "@/core/project-tree/tree-view";
import type { ImportedTree, TreeRow } from "@/features/import/tree-rows";

function isHiddenName(name: string): boolean {
  return name.startsWith(".") && name !== "." && name !== "..";
}

function countNotes(full: TreeView, dirId: string): number {
  let total = 0;
  for (const child of full.children(dirId)) {
    if (isHiddenName(child.name)) continue;
    if (child.kind === "file") total += 1;
    else total += countNotes(full, child.entryId);
  }
  return total;
}

function isNoteContainer(full: TreeView, parentId: string): boolean {
  const dir = full.entry(parentId);
  return dir?.kind === "dir" && classifyDocumentKind(dir.path) === "note";
}

export function withNotesRows(imported: ImportedTree, full: TreeView): ImportedTree {
  const cache = new Map<string, readonly TreeRow[]>();
  return {
    root: imported.root,
    rows(parentId) {
      const cached = cache.get(parentId);
      if (cached) return cached;
      let built: readonly TreeRow[];
      if (isNoteContainer(full, parentId)) {
        built = full
          .children(parentId)
          .filter((child) => !isHiddenName(child.name))
          .map((node): TreeRow => ({ origin: "tree", node }));
      } else {
        const base = imported.rows(parentId);
        const contextDir = full
          .children(parentId)
          .find(
            (child): child is TreeDirectory => child.kind === "dir" && child.name === ".context",
          );
        const count = contextDir ? countNotes(full, contextDir.entryId) : 0;
        built =
          contextDir && count > 0 ? [...base, { origin: "notes", dir: contextDir, count }] : base;
      }
      cache.set(parentId, built);
      return built;
    },
  };
}
