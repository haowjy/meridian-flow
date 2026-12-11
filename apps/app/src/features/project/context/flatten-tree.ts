import type { CommandRecord } from "@meridian/command-driver";
import type { ReactNode } from "react";
import { withGone } from "@/components/app/RowWord";
import type { GoneTreeEntry } from "@/core/project-tree/tree-undo";
import type { TreeDirectory, TreeFile } from "@/core/project-tree/tree-view";
import { type PendingRow, plainTree, rowId } from "@/features/import/tree-rows";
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
  sectionId: string;
};

type TreeFlatRowBase = FlatRowBase & {
  env: TreeEnv;
};

export type FlatSectionRow = FlatRowBase & {
  kind: "section";
  focusKey: string;
  isOpen: boolean;
  onToggle: () => void;
  dropKey?: string;
  ariaLevel: 1;
  ariaPosInSet: number;
  ariaSetSize: number;
  render: (props: { treeItem: TreeItemAria; focusKey: string }) => ReactNode;
};

export type FlatCustomRow = FlatRowBase & {
  kind: "custom";
  pinned?: boolean;
  render: () => ReactNode;
};

export type FlatDirRow = TreeFlatRowBase & {
  kind: "dir";
  focusKey: string;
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

export type FlatFileRow = TreeFlatRowBase & {
  kind: "file";
  focusKey: string;
  entryKey: string;
  file: TreeFile;
  parent: DropFolder | null;
  ariaLevel: number;
  ariaPosInSet: number;
  ariaSetSize: number;
};

export type FlatGoneRow = TreeFlatRowBase & {
  kind: "gone";
  goneKey: string;
  row: GoneTreeEntry;
};

export type FlatPendingRow = TreeFlatRowBase & {
  kind: "pending";
  row: PendingRow;
};

export type FlatCopyRow = TreeFlatRowBase & {
  kind: "copy";
  record: CommandRecord;
};

export type FlatCreateRow = TreeFlatRowBase & {
  kind: "create";
  createKind: ContextCreateKind;
  parentId: string;
  parentPath: string;
};

export type FlatTreeRow =
  | FlatSectionRow
  | FlatCustomRow
  | FlatDirRow
  | FlatFileRow
  | FlatGoneRow
  | FlatPendingRow
  | FlatCopyRow
  | FlatCreateRow;

export type FlatNavigableRow = FlatSectionRow | FlatDirRow | FlatFileRow;
export type FlatSelectableRow = FlatDirRow | FlatFileRow;

export function isNavigableRow(row: FlatTreeRow): row is FlatNavigableRow {
  return row.kind === "section" || row.kind === "dir" || row.kind === "file";
}

export function isSelectableRow(row: FlatTreeRow): row is FlatSelectableRow {
  return row.kind === "dir" || row.kind === "file";
}

export type TreeSectionHeader = {
  depth: number;
  isOpen: boolean;
  onToggle: () => void;
  dropKey?: string;
  render: (props: { treeItem: TreeItemAria; focusKey: string }) => ReactNode;
};

export type TreeSectionBlock = {
  key: string;
  depth: number;
  pinned?: boolean;
  render: () => ReactNode;
};

export type TreeSectionTree = {
  env: TreeEnv;
  rootId: string;
  rootPath: string;
  rootParent?: DropFolder | null;
  baseDepth?: number;
};

export type TreeSection = {
  id: string;
  header?: TreeSectionHeader;
  beforeTree?: readonly TreeSectionBlock[];
  tree?: TreeSectionTree | null;
  afterTree?: readonly TreeSectionBlock[];
};

export type FolderRange = { startIndex: number; endIndex: number };

export type FlattenedTree = {
  rows: readonly FlatTreeRow[];
  folderRanges: ReadonlyMap<string, FolderRange>;
  indexByEntryKey: ReadonlyMap<string, number>;
  indexByFocusKey: ReadonlyMap<string, number>;
  indexByDocumentKey: ReadonlyMap<string, number>;
  createIndex: number;
  pinnedCustomIndices: readonly number[];
};

type FlattenAcc = {
  rows: FlatTreeRow[];
  folderRanges: Map<string, FolderRange>;
  indexByEntryKey: Map<string, number>;
  indexByFocusKey: Map<string, number>;
  indexByDocumentKey: Map<string, number>;
  createIndex: number;
  pinnedCustomIndices: number[];
};

function createAcc(): FlattenAcc {
  return {
    rows: [],
    folderRanges: new Map(),
    indexByEntryKey: new Map(),
    indexByFocusKey: new Map(),
    indexByDocumentKey: new Map(),
    createIndex: -1,
    pinnedCustomIndices: [],
  };
}

function countTopLevelTreeItems(treeSection: TreeSectionTree): number {
  const { env, rootId } = treeSection;
  if (!rootId) return 0;
  const source = env.rows ?? plainTree(env.tree);
  const children = source.rows(rootId);
  let count = 0;
  for (const child of children) {
    if (child.origin === "import") continue;
    if (!env.visibleIds || env.visibleIds.has(child.node.entryId)) count += 1;
  }
  return count;
}

function appendFlattenedTree(
  acc: FlattenAcc,
  {
    sectionId,
    env,
    rootId,
    rootPath,
    rootParent = null,
    baseDepth = 0,
    initialParentIndex = -1,
    ariaLevelBase = 1,
    rootPosOffset = 0,
    rootSetSizeOverride,
    copiesByParent,
  }: {
    sectionId: string;
    env: TreeEnv;
    rootId: string;
    rootPath: string;
    rootParent?: DropFolder | null;
    baseDepth?: number;
    initialParentIndex?: number;
    ariaLevelBase?: number;
    rootPosOffset?: number;
    rootSetSizeOverride?: number;
    copiesByParent?: ReadonlyMap<string, readonly CommandRecord[]>;
  },
): number {
  const source = env.rows ?? plainTree(env.tree);
  const treeRootId = env.tree.root.entryId;
  const keyPrefix = `${sectionId}:`;
  const creating = env.creation?.creating;
  let rootItemCount = 0;

  function visit(
    parentId: string,
    parentPath: string,
    depth: number,
    parent: DropFolder | null,
    parentIndex: number,
    isRootLevel: boolean,
  ) {
    const children = parentId ? source.rows(parentId) : [];
    const shown = children.filter(
      (child) =>
        child.origin === "import" || !env.visibleIds || env.visibleIds.has(child.node.entryId),
    );
    const held = withGone(shown, rowId, env.notices.deleted(parentId));

    // Count real treeitems (dirs + files) for WAI-ARIA aria-setsize / aria-posinset.
    let localSetSize = 0;
    for (const item of held) {
      if (!item.gone && item.row.origin !== "import") localSetSize += 1;
    }
    if (isRootLevel) rootItemCount = localSetSize;
    const setSize =
      isRootLevel && rootSetSizeOverride !== undefined ? rootSetSizeOverride : localSetSize;

    let posInSet = isRootLevel ? rootPosOffset : 0;
    for (const item of held) {
      if (item.gone) {
        acc.rows.push({
          kind: "gone",
          key: `${keyPrefix}gone:${item.key}`,
          sectionId,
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
        acc.rows.push({
          kind: "pending",
          key: `${keyPrefix}pending:${child.id}`,
          sectionId,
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
        const startIndex = acc.rows.length;
        acc.indexByEntryKey.set(entryKey, startIndex);
        acc.indexByFocusKey.set(entryKey, startIndex);
        acc.rows.push({
          kind: "dir",
          key: `${keyPrefix}${item.key}`,
          sectionId,
          env,
          focusKey: entryKey,
          entryKey,
          dropKey,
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
          visit(dir.entryId, dir.path, depth + 1, folder, startIndex, false);
        }
        acc.folderRanges.set(dropKey, { startIndex, endIndex: acc.rows.length - 1 });
      } else {
        const file = child.node;
        const entryKey = `file:${file.entryId}`;
        const index = acc.rows.length;
        acc.indexByEntryKey.set(entryKey, index);
        acc.indexByFocusKey.set(entryKey, index);
        acc.indexByDocumentKey.set(`${sectionId}:${file.documentId}`, index);
        acc.rows.push({
          kind: "file",
          key: `${keyPrefix}${item.key}`,
          sectionId,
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
      }
    }

    const copies = parentId ? copiesByParent?.get(parentId) : undefined;
    if (copies) {
      for (const record of copies) {
        acc.rows.push({
          kind: "copy",
          key: `${keyPrefix}copy:${record.id}`,
          sectionId,
          env,
          record,
          depth,
          parentIndex,
        });
      }
    }

    if (creating && creating.parentPath === parentPath) {
      acc.createIndex = acc.rows.length;
      acc.rows.push({
        kind: "create",
        key: `${keyPrefix}create:${parentPath}:${creating.kind}`,
        sectionId,
        env,
        createKind: creating.kind,
        parentId,
        parentPath,
        depth,
        parentIndex,
      });
    }
  }

  visit(rootId, rootPath, baseDepth, rootParent, initialParentIndex, true);
  return rootItemCount;
}

export function flattenTree({
  sectionId = "",
  env,
  rootId,
  rootPath,
  rootParent = null,
  baseDepth = 0,
  copiesByParent,
}: {
  sectionId?: string;
  env: TreeEnv;
  rootId: string;
  rootPath: string;
  rootParent?: DropFolder | null;
  baseDepth?: number;
  copiesByParent?: ReadonlyMap<string, readonly CommandRecord[]>;
}): FlattenedTree {
  const acc = createAcc();
  appendFlattenedTree(acc, {
    sectionId,
    env,
    rootId,
    rootPath,
    rootParent,
    baseDepth,
    copiesByParent,
  });
  return acc;
}

export function flattenTreeSections({
  sections,
  copyRecords,
}: {
  sections: readonly TreeSection[];
  copyRecords?: readonly CommandRecord[];
}): FlattenedTree {
  const acc = createAcc();
  const hasMultiple = sections.length > 1;

  let rootSetSize = 0;
  if (hasMultiple) {
    for (const section of sections) {
      if (section.header) rootSetSize += 1;
      else if (section.tree) rootSetSize += countTopLevelTreeItems(section.tree);
    }
  } else if (sections[0]?.header) {
    rootSetSize = 1;
  }

  let rootPosInSet = 0;
  for (const section of sections) {
    const keyPrefix = `${section.id}:`;
    let headerIndex = -1;

    if (section.header) {
      rootPosInSet += 1;
      headerIndex = acc.rows.length;
      const focusKey = `section:${section.id}`;
      acc.indexByFocusKey.set(focusKey, headerIndex);
      acc.rows.push({
        kind: "section",
        key: `${keyPrefix}section`,
        sectionId: section.id,
        focusKey,
        depth: section.header.depth,
        parentIndex: -1,
        isOpen: section.header.isOpen,
        onToggle: section.header.onToggle,
        dropKey: section.header.dropKey,
        ariaLevel: 1,
        ariaPosInSet: rootPosInSet,
        ariaSetSize: rootSetSize,
        render: section.header.render,
      });
    }

    const sectionOpen = !section.header || section.header.isOpen;
    if (sectionOpen) {
      if (section.beforeTree) {
        for (const block of section.beforeTree) {
          const idx = acc.rows.length;
          if (block.pinned) acc.pinnedCustomIndices.push(idx);
          acc.rows.push({
            kind: "custom",
            key: `${keyPrefix}custom:${block.key}`,
            sectionId: section.id,
            depth: block.depth,
            parentIndex: headerIndex,
            pinned: block.pinned,
            render: block.render,
          });
        }
      }

      if (section.tree) {
        const copiesByParent =
          copyRecords && copyRecords.length > 0
            ? groupCopyRowsByParent(copyRecords, section.tree.env.projectId, section.tree.env.tree)
            : undefined;
        const addedRootItems = appendFlattenedTree(acc, {
          sectionId: section.id,
          env: section.tree.env,
          rootId: section.tree.rootId,
          rootPath: section.tree.rootPath,
          rootParent: section.tree.rootParent,
          baseDepth: section.tree.baseDepth,
          initialParentIndex: headerIndex,
          ariaLevelBase: section.header ? 2 : 1,
          rootPosOffset: section.header ? 0 : rootPosInSet,
          rootSetSizeOverride: section.header ? undefined : hasMultiple ? rootSetSize : undefined,
          copiesByParent,
        });
        if (!section.header) rootPosInSet += addedRootItems;
      }

      if (section.afterTree) {
        for (const block of section.afterTree) {
          const idx = acc.rows.length;
          if (block.pinned) acc.pinnedCustomIndices.push(idx);
          acc.rows.push({
            kind: "custom",
            key: `${keyPrefix}custom:${block.key}`,
            sectionId: section.id,
            depth: block.depth,
            parentIndex: headerIndex,
            pinned: block.pinned,
            render: block.render,
          });
        }
      }
    }

    if (section.header?.dropKey && headerIndex >= 0) {
      acc.folderRanges.set(section.header.dropKey, {
        startIndex: headerIndex,
        endIndex: acc.rows.length - 1,
      });
    }
  }

  return acc;
}
