import type { CommandRecord } from "@meridian/command-driver";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { withGone } from "@/components/app/RowWord";
import type { GoneTreeEntry } from "@/core/project-tree/tree-undo";
import type { TreeDirectory, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { type ImportedTree, type PendingRow, plainTree, rowId } from "@/features/import/tree-rows";
import type { ContextCreateKind } from "./context-create-kind";
import { type TreeDropTarget, treeDropTargetKey } from "./tree-drop/tree-drop";
import type { TreeRowFeedback } from "./use-tree-feedback";

export type DropFolder = NonNullable<TreeDropTarget["folder"]>;

type FlatRowBase = {
  key: string;
  depth: number;
  parentIndex: number;
};

export type FlatDirRow = FlatRowBase & {
  kind: "dir";
  entryKey: string;
  dropKey: string;
  dir: TreeDirectory;
  folder: DropFolder;
  parent: DropFolder | null;
  isOpen: boolean;
  ariaLevel: number;
  ariaPosInSet: number;
  ariaSetSize: number;
};

export type FlatFileRow = FlatRowBase & {
  kind: "file";
  entryKey: string;
  file: TreeFile;
  parent: DropFolder | null;
  ariaLevel: number;
  ariaPosInSet: number;
  ariaSetSize: number;
};

export type FlatGoneRow = FlatRowBase & {
  kind: "gone";
  goneKey: string;
  row: GoneTreeEntry;
};

export type FlatPendingRow = FlatRowBase & {
  kind: "pending";
  row: PendingRow;
};

export type FlatCopyRow = FlatRowBase & {
  kind: "copy";
  record: CommandRecord;
};

export type FlatCreateRow = FlatRowBase & {
  kind: "create";
  createKind: ContextCreateKind;
  parentId: string;
  parentPath: string;
};

export type FlatTreeRow =
  | FlatDirRow
  | FlatFileRow
  | FlatGoneRow
  | FlatPendingRow
  | FlatCopyRow
  | FlatCreateRow;

export type FolderRange = { startIndex: number; endIndex: number };

export type FlattenedTree = {
  rows: readonly FlatTreeRow[];
  folderRanges: ReadonlyMap<string, FolderRange>;
  indexByEntryKey: ReadonlyMap<string, number>;
  indexByDocumentId: ReadonlyMap<string, number>;
  createIndex: number;
};

export function flattenTree({
  tree,
  rows: importedRows,
  scheme,
  rootId,
  rootPath,
  rootParent,
  baseDepth = 0,
  isExpanded,
  notices,
  visibleIds,
  creating,
  copiesByParent,
}: {
  tree: TreeView;
  rows?: ImportedTree;
  scheme: ProjectContextTreeScheme;
  rootId: string;
  rootPath: string;
  rootParent: DropFolder | null;
  baseDepth?: number;
  isExpanded: (entryId: string) => boolean;
  notices: TreeRowFeedback;
  visibleIds?: ReadonlySet<string>;
  creating?: { kind: ContextCreateKind; parentPath: string } | null;
  copiesByParent?: ReadonlyMap<string, readonly CommandRecord[]>;
}): FlattenedTree {
  const source = importedRows ?? plainTree(tree);
  const treeRootId = tree.root.entryId;
  const flat: FlatTreeRow[] = [];
  const folderRanges = new Map<string, FolderRange>();
  const indexByEntryKey = new Map<string, number>();
  const indexByDocumentId = new Map<string, number>();
  let createIndex = -1;

  function visit(
    parentId: string,
    parentPath: string,
    depth: number,
    parent: DropFolder | null,
    parentIndex: number,
  ) {
    const children = parentId ? source.rows(parentId) : [];
    const shown = children.filter(
      (child) => child.origin === "import" || !visibleIds || visibleIds.has(child.node.entryId),
    );
    const held = withGone(shown, rowId, notices.deleted(parentId));

    // Count real treeitems (dirs + files) for WAI-ARIA aria-setsize / aria-posinset.
    let setSize = 0;
    for (const item of held) {
      if (!item.gone && item.row.origin !== "import") setSize += 1;
    }

    let posInSet = 0;
    for (const item of held) {
      if (item.gone) {
        flat.push({
          kind: "gone",
          key: `gone:${item.key}`,
          goneKey: item.key,
          row: item.row,
          depth,
          parentIndex,
        });
        continue;
      }

      const child = item.row;
      if (child.origin === "import") {
        flat.push({
          kind: "pending",
          key: `pending:${child.id}`,
          row: child,
          depth,
          parentIndex,
        });
        continue;
      }

      posInSet += 1;
      if (child.node.kind === "dir") {
        const dir = child.node;
        const folder: DropFolder = {
          entryId: dir.entryId,
          path: dir.path,
          uri: dir.uri,
          name: dir.name,
        };
        const isOpen = isExpanded(dir.entryId);
        const entryKey = `folder:${dir.entryId}`;
        const dropKey = treeDropTargetKey({ scheme, treeRootId, folder });
        const startIndex = flat.length;
        indexByEntryKey.set(entryKey, startIndex);
        flat.push({
          kind: "dir",
          key: item.key,
          entryKey,
          dropKey,
          dir,
          folder,
          parent,
          isOpen,
          depth,
          parentIndex,
          ariaLevel: depth - baseDepth + 1,
          ariaPosInSet: posInSet,
          ariaSetSize: setSize,
        });
        if (isOpen) {
          visit(dir.entryId, dir.path, depth + 1, folder, startIndex);
        }
        folderRanges.set(dropKey, { startIndex, endIndex: flat.length - 1 });
      } else {
        const file = child.node;
        const entryKey = `file:${file.entryId}`;
        const index = flat.length;
        indexByEntryKey.set(entryKey, index);
        indexByDocumentId.set(file.documentId, index);
        flat.push({
          kind: "file",
          key: item.key,
          entryKey,
          file,
          parent,
          depth,
          parentIndex,
          ariaLevel: depth - baseDepth + 1,
          ariaPosInSet: posInSet,
          ariaSetSize: setSize,
        });
      }
    }

    const copies = parentId ? copiesByParent?.get(parentId) : undefined;
    if (copies) {
      for (const record of copies) {
        flat.push({
          kind: "copy",
          key: `copy:${record.id}`,
          record,
          depth,
          parentIndex,
        });
      }
    }

    if (creating && creating.parentPath === parentPath) {
      createIndex = flat.length;
      flat.push({
        kind: "create",
        key: `create:${parentPath}:${creating.kind}`,
        createKind: creating.kind,
        parentId,
        parentPath,
        depth,
        parentIndex,
      });
    }
  }

  visit(rootId, rootPath, baseDepth, rootParent, -1);

  return {
    rows: flat,
    folderRanges,
    indexByEntryKey,
    indexByDocumentId,
    createIndex,
  };
}
