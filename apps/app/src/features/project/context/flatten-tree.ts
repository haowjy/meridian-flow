import type { CommandRecord } from "@meridian/command-driver";
import { classifyTreeEntry } from "@meridian/contracts/address";
import { withGone } from "@/components/app/RowWord";
import type { GoneTreeEntry } from "@/core/project-tree/tree-undo";
import type { TreeDirectory, TreeFile } from "@/core/project-tree/tree-view";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import { type PendingRow, plainTree, rowId } from "@/features/import/tree-rows";
import type { DocNoteItem } from "../note-popout/note-links";
import type { TreeEnv } from "./ContextTreeRows";
import { groupCopyRowsByParent } from "./CopyRows";
import type { ContextCreateKind } from "./context-create-kind";
import { type TreeDropTarget, treeDropTargetKey } from "./tree-drop/tree-drop";

export type DropFolder = NonNullable<TreeDropTarget["folder"]>;

export type TreeItemAria = {
  level: number;
  posInSet: number;
  setSize: number;
  tabIndex: number;
};

type FlatRowBase = {
  key: string;
  depth: number;
  parentIndex: number;
  env: TreeEnv;
};

export type FlatDirRow = FlatRowBase & {
  kind: "dir";
  focusKey: string;
  entryKey: string;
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
  focusKey: string;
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

export type FlatNoteRefRow = FlatRowBase & {
  kind: "noteref";
  holderDocId: string;
  holderFolder: string;
  item: DocNoteItem;
};

export type FlatFolderNotesRow = FlatRowBase & {
  kind: "folder-notes";
  folderPath: string;
  count: number;
  isOpen: boolean;
};

export type FlatStoredNoteRow = FlatRowBase & {
  kind: "stored-note";
  focusKey: string;
  entryKey: string;
  file: TreeFile;
  ariaLevel: number;
  ariaPosInSet: number;
  ariaSetSize: number;
};

export type FlatTreeRow =
  | FlatDirRow
  | FlatFileRow
  | FlatGoneRow
  | FlatPendingRow
  | FlatCopyRow
  | FlatCreateRow
  | FlatNoteRefRow
  | FlatFolderNotesRow
  | FlatStoredNoteRow;

export type FlatSelectableRow = FlatDirRow | FlatFileRow | FlatStoredNoteRow;

export function isSelectableRow(row: FlatTreeRow): row is FlatSelectableRow {
  return row.kind === "dir" || row.kind === "file" || row.kind === "stored-note";
}

export type FolderRange = { startIndex: number; endIndex: number };

export type FlattenedTree = {
  rows: readonly FlatTreeRow[];
  folderRanges: ReadonlyMap<string, FolderRange>;
  indexByFocusKey: ReadonlyMap<string, number>;
  indexByDocumentId: ReadonlyMap<string, number>;
  createIndex: number;
};

export type FlattenTreeInput = {
  env: TreeEnv;
  rootId: string;
  rootPath: string;
  rootParent?: DropFolder | null;
  baseDepth?: number;
  ariaLevelBase?: number;
  copyRecords?: readonly CommandRecord[];
};

export function flattenTree({
  env,
  rootId,
  rootPath,
  rootParent = null,
  baseDepth = 0,
  ariaLevelBase = 1,
  copyRecords,
}: FlattenTreeInput): FlattenedTree {
  const rows: FlatTreeRow[] = [];
  const folderRanges = new Map<string, FolderRange>();
  const indexByFocusKey = new Map<string, number>();
  const indexByDocumentId = new Map<string, number>();
  let createIndex = -1;

  const source = env.rows ?? plainTree(env.tree);
  const treeRootId = env.tree.root.entryId;
  const creating = env.creation?.creating;
  const copiesByParent =
    copyRecords && copyRecords.length > 0
      ? groupCopyRowsByParent(copyRecords, env.projectId, env.tree)
      : undefined;

  function visit(
    parentId: string,
    parentPath: string,
    depth: number,
    parent: DropFolder | null,
    parentIndex: number,
  ) {
    const children = parentId ? source.rows(parentId) : [];
    const shown = children.filter(
      (child) =>
        child.origin === "import" || !env.visibleIds || env.visibleIds.has(child.node.entryId),
    );
    const held = withGone(shown, rowId, env.notices.deleted(parentId));

    let setSize = 0;
    for (const item of held) {
      if (!item.gone && item.row.origin !== "import") setSize += 1;
    }

    let posInSet = 0;
    for (const item of held) {
      if (item.gone) {
        rows.push({
          kind: "gone",
          key: `gone:${item.key}`,
          env,
          goneKey: item.key,
          row: item.row,
          depth,
          parentIndex,
        });
        continue;
      }

      const child = item.row;
      if (child.origin === "import") {
        rows.push({
          kind: "pending",
          key: `pending:${child.id}`,
          env,
          row: child,
          depth,
          parentIndex,
        });
        continue;
      }

      posInSet += 1;
      const ariaLevel = depth - baseDepth + ariaLevelBase;
      if (child.node.kind === "dir") {
        const dir = child.node;
        const folder: DropFolder = {
          entryId: dir.entryId,
          path: dir.path,
          uri: dir.uri,
          name: dir.name,
        };
        const isOpen = env.isExpanded(dir.entryId);
        const entryKey = `folder:${dir.entryId}`;
        const dropKey = treeDropTargetKey({ scheme: env.scheme, treeRootId, folder });
        const startIndex = rows.length;
        indexByFocusKey.set(entryKey, startIndex);
        rows.push({
          kind: "dir",
          key: item.key,
          env,
          focusKey: entryKey,
          entryKey,
          dir,
          folder,
          parent,
          isOpen,
          depth,
          parentIndex,
          ariaLevel,
          ariaPosInSet: posInSet,
          ariaSetSize: setSize,
        });
        if (isOpen) {
          visit(dir.entryId, dir.path, depth + 1, folder, startIndex);
        }
        folderRanges.set(dropKey, { startIndex, endIndex: rows.length - 1 });
      } else {
        const file = child.node;
        const entryKey = `file:${file.entryId}`;
        const index = rows.length;
        indexByFocusKey.set(entryKey, index);
        indexByDocumentId.set(file.documentId, index);
        rows.push({
          kind: "file",
          key: item.key,
          env,
          focusKey: entryKey,
          entryKey,
          file,
          parent,
          depth,
          parentIndex,
          ariaLevel,
          ariaPosInSet: posInSet,
          ariaSetSize: setSize,
        });
        if (env.notes && classifyTreeEntry(file.path) === "normal") {
          const docNotes = env.notes.notesFor(file.documentId);
          if (docNotes.length > 0 && env.notes.isDocExpanded(file.documentId)) {
            const holderFolder = owningFolderOfPath(file.path);
            for (const noteItem of docNotes) {
              rows.push({
                kind: "noteref",
                key: `noteref:${file.documentId}:${noteItem.documentId}`,
                env,
                holderDocId: file.documentId,
                holderFolder,
                item: noteItem,
                depth: depth + 1,
                parentIndex: index,
              });
            }
          }
        }
      }
    }

    const copies = parentId ? copiesByParent?.get(parentId) : undefined;
    if (copies) {
      for (const record of copies) {
        rows.push({
          kind: "copy",
          key: `copy:${record.id}`,
          env,
          record,
          depth,
          parentIndex,
        });
      }
    }

    if (creating && creating.parentPath === parentPath) {
      createIndex = rows.length;
      rows.push({
        kind: "create",
        key: `create:${parentPath}:${creating.kind}`,
        env,
        createKind: creating.kind,
        parentId,
        parentPath,
        depth,
        parentIndex,
      });
    }

    if (env.notes) {
      const folderPath = parentPath.replace(/^\/+/, "");
      const storedNotes = env.notes.storedNotesIn(folderPath);
      if (storedNotes.length > 0) {
        const isOpen = env.notes.isFolderNotesExpanded(folderPath);
        rows.push({
          kind: "folder-notes",
          key: `folder-notes:${folderPath || "__root__"}`,
          env,
          folderPath,
          count: storedNotes.length,
          isOpen,
          depth,
          parentIndex,
        });
        if (isOpen) {
          const noteAriaLevel = depth + 1 - baseDepth + ariaLevelBase;
          const noteSetSize = storedNotes.length;
          for (let i = 0; i < storedNotes.length; i += 1) {
            const noteFile = storedNotes[i] as TreeFile;
            const entryKey = `file:${noteFile.entryId}`;
            indexByFocusKey.set(entryKey, rows.length);
            rows.push({
              kind: "stored-note",
              key: `stored-note:${noteFile.entryId}`,
              env,
              focusKey: entryKey,
              entryKey,
              file: noteFile,
              depth: depth + 1,
              parentIndex,
              ariaLevel: noteAriaLevel,
              ariaPosInSet: i + 1,
              ariaSetSize: noteSetSize,
            });
          }
        }
      }
    }
  }

  visit(rootId, rootPath, baseDepth, rootParent, -1);

  return { rows, folderRanges, indexByFocusKey, indexByDocumentId, createIndex };
}
