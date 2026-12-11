import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { parseToolAddress, visibleMountedPath } from "@meridian/contracts/address";
import type { ContextOwner, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import type { Virtualizer } from "@tanstack/react-virtual";
import { Folder, FolderOpen, LoaderCircle, type LucideIcon } from "lucide-react";
import {
  createContext,
  type KeyboardEvent,
  memo,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { withGone } from "@/components/app/RowWord";
import { contentInset, ListRow, ListRowField } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { useVirtualList, VirtualList } from "@/components/ui/virtual-list";
import type { TreeDirectory, TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { useRevealImport } from "@/features/import/ImportProvider";
import { type ImportedTree, type PendingRow, plainTree, rowId } from "@/features/import/tree-rows";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { focusWhenFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { useShellTreeVersion } from "../tree-version";
import { CopyRowItem, CopyRows, CopyRowsProvider, useCopyRowsByParent } from "./CopyRows";
import type { ContextCreateKind } from "./context-create-kind";
import { parentContextEntryPath } from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { EntryDestinationPicker } from "./EntryDestinationPicker";
import { EntryNameField } from "./EntryNameField";
import { type DragEntry, dragEntry } from "./entry-drag/entry";
import {
  type SelectionGrant,
  useOptionalEntrySelection,
  type VirtualSelectionSource,
} from "./entry-drag/selection";
import { useEntryRow } from "./entry-drag/use-entry-row";
import {
  type DropFolder,
  type FlatDirRow,
  type FlatFileRow,
  type FlatTreeRow,
  type FolderRange,
  flattenTree,
} from "./flatten-tree";
import { DropRegion, InsertionLine } from "./tree-drop/DropRegion";
import { useTreeDropOver, useTreeDropTarget } from "./tree-drop/tree-drop";
import { useCreateEntryForm } from "./use-create-entry-form";
import {
  type EntryCapabilities,
  type EntryCreation,
  entryActions,
  useEntryInteraction,
} from "./use-entry-interaction";
import { useRenameEntryForm } from "./use-rename-entry-form";
import type { TreeRowFeedback } from "./use-tree-feedback";

export type TreeEnv = {
  projectId: string;
  owner: ContextOwner;
  capabilities: EntryCapabilities;
  scheme: ProjectContextTreeScheme;
  activeDocumentId: string | null;
  changed?: ReadonlySet<string> | null;
  meta?: (file: TreeFile) => ReactNode;
  crossedOut?: (file: TreeFile) => boolean;
  folderEnd?: (dir: TreeDirectory, open: boolean) => ReactNode;
  creation?: {
    creating: { kind: ContextCreateKind; parentPath: string } | null;
    request: EntryCreation;
    done: () => void;
    createdFile: (node: string) => void;
    createdFolder: string | null;
    setCreatedFolder: (node: string | null) => void;
    placeAt: (folderPath: string) => void;
  };
  onSelectFile: (scheme: ProjectContextTreeScheme, file: TreeFile) => void;
  notices: TreeRowFeedback;
  onRequestDelete: (entries: readonly DragEntry[]) => void;
  editCopy?: (entry: TreeEntry) => (() => void) | null;
  onExtractToSpace?: (dir: TreeDirectory) => void;
  importHere?: {
    folders: boolean;
    start: (
      folder: { entryId: string; path: string; uri: string; name: string } | null,
      kind: "folder" | "files",
    ) => void;
  };
  isExpanded: (entryId: string) => boolean;
  toggleEntry: (entryId: string) => void;
  tree: TreeView;
  rows?: ImportedTree;
  visibleIds?: ReadonlySet<string>;
};

const TreeEnvContext = createContext<TreeEnv | null>(null);

export function TreeEnvProvider({ value, children }: { value: TreeEnv; children: ReactNode }) {
  return (
    <TreeEnvContext.Provider value={value}>
      <CopyRowsProvider projectId={value.projectId} tree={value.tree}>
        {children}
      </CopyRowsProvider>
    </TreeEnvContext.Provider>
  );
}

function useTreeEnv(): TreeEnv {
  const env = useContext(TreeEnvContext);
  if (!env) throw new Error("Tree rows require a scheme environment");
  return env;
}

export function TreeGroup({ depth, children }: { depth: number; children: ReactNode }) {
  return (
    <div className="relative isolate">
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-y-1 z-10 border-l border-border-subtle only:hidden"
        style={{ left: contentInset(depth - 1) + 8 }}
      />
    </div>
  );
}

export function TreeChildren({
  parentId,
  parentPath,
  depth,
  parent = null,
}: {
  parentId: string;
  parentPath: string;
  depth: number;
  parent?: DropFolder | null;
}) {
  const env = useTreeEnv();
  const rows = useMemo(() => env.rows ?? plainTree(env.tree), [env.rows, env.tree]);
  const children = parentId ? rows.rows(parentId) : [];
  const shown = children.filter(
    (child) =>
      child.origin === "import" || !env.visibleIds || env.visibleIds.has(child.node.entryId),
  );
  const held = withGone(shown, rowId, env.notices.deleted(parentId));
  return (
    <>
      {held.map((item) => {
        if (item.gone)
          return (
            <ListRow
              key={item.key}
              depth={depth}
              gone
              icon={item.row.kind === "folder" ? Folder : fileKindIcon(item.row.name)}
              title={item.row.name}
              notice={env.notices.word(item.key)}
            />
          );
        const child = item.row;
        return child.origin === "import" ? (
          <PendingTreeRow key={child.id} row={child} depth={depth} />
        ) : child.node.kind === "dir" ? (
          <DirRow key={item.key} dir={child.node} depth={depth} parent={parent} />
        ) : (
          <FileRow key={item.key} file={child.node} depth={depth} parent={parent} />
        );
      })}
      <CopyRows parentId={parentId} depth={depth} />
      {env.creation?.creating?.parentPath === parentPath ? (
        <CreateRow
          kind={env.creation?.creating.kind}
          parentId={parentId}
          parent={parentPath}
          depth={depth}
        />
      ) : null}
    </>
  );
}

export type VirtualTreeHandle = {
  focusKey(key: string, align?: "start" | "auto"): void;
  scrollToKey(key: string, align?: "start" | "auto"): void;
};

const ESTIMATED_ROW_HEIGHT = 28;
const COARSE_ROW_HEIGHT = 44;
const TREE_OVERSCAN = 8;
const SELECTION_GRANTS = ["move", "delete", "restore"] as const satisfies readonly SelectionGrant[];

function isTextField(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest("input, textarea, [contenteditable]") !== null)
  );
}

function isFocusableRow(row: FlatTreeRow): row is FlatDirRow | FlatFileRow {
  return row.kind === "dir" || row.kind === "file";
}

function buildDragEntry(
  node: TreeEntry,
  scheme: ProjectContextTreeScheme,
  owner: ContextOwner,
  draftId: string | undefined,
): DragEntry {
  const mount = parseToolAddress(node.uri)?.mount;
  const draft = mount?.kind === "space" ? draftId : undefined;
  const mountAlias = mount?.kind === "mount" ? mount.alias : undefined;
  return {
    ...dragEntry(node, draft),
    ...(mountAlias ? { copyFrom: { scheme, mountAlias, owner, path: node.path } } : {}),
  };
}

export function VirtualContextTree({
  parentId,
  parentPath,
  parent = null,
  label,
  scrollElementRef,
  handleRef,
}: {
  parentId: string;
  parentPath: string;
  parent?: DropFolder | null;
  label: string;
  scrollElementRef: RefObject<HTMLDivElement | null> | null;
  handleRef?: RefObject<VirtualTreeHandle | null>;
}) {
  const env = useTreeEnv();
  const copies = useCopyRowsByParent();
  const selection = useOptionalEntrySelection();
  const shell = useShellTreeVersion();
  const coarse = useCoarsePointer();
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [pinnedKeys, setPinnedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [pendingFocus, setPendingFocus] = useState<{
    key: string;
    align: "start" | "auto";
    seq: number;
  } | null>(null);
  const focusSeq = useRef(0);
  const lastRevealedDoc = useRef<string | null>(null);

  const flattened = useMemo(
    () =>
      flattenTree({
        tree: env.tree,
        rows: env.rows,
        scheme: env.scheme,
        rootId: parentId,
        rootPath: parentPath,
        rootParent: parent,
        isExpanded: env.isExpanded,
        notices: env.notices,
        visibleIds: env.visibleIds,
        creating: env.creation?.creating,
        copiesByParent: copies?.byParent,
      }),
    [
      env.tree,
      env.rows,
      env.scheme,
      parentId,
      parentPath,
      parent,
      env.isExpanded,
      env.notices,
      env.visibleIds,
      env.creation?.creating,
      copies?.byParent,
    ],
  );

  // Measure vertical offset below any beforeTree content inside the shared scroll container.
  useLayoutEffect(() => {
    const scroller = scrollElementRef?.current;
    const list = listRef.current;
    if (!scroller || !list) return;
    const measure = () => {
      const margin = Math.max(
        0,
        Math.round(
          list.getBoundingClientRect().top -
            scroller.getBoundingClientRect().top +
            scroller.scrollTop,
        ),
      );
      setScrollMargin((prev) => (prev === margin ? prev : margin));
    };
    measure();
    const observer = new ResizeObserver(measure);
    if (list.parentElement) observer.observe(list.parentElement);
    for (const sibling of Array.from(scroller.children)) {
      if (sibling !== list.parentElement) observer.observe(sibling);
    }
    return () => observer.disconnect();
  }, [scrollElementRef]);

  const onPinChange = useCallback((entryKey: string, pinned: boolean) => {
    setPinnedKeys((current) => {
      const has = current.has(entryKey);
      if (has === pinned) return current;
      const next = new Set(current);
      if (pinned) next.add(entryKey);
      else next.delete(entryKey);
      return next;
    });
  }, []);

  const pinnedIndices = useMemo(() => {
    const indices: number[] = [];
    if (focusedKey) {
      const idx = flattened.indexByEntryKey.get(focusedKey);
      if (idx !== undefined) indices.push(idx);
    }
    if (pendingFocus) {
      const idx = flattened.indexByEntryKey.get(pendingFocus.key);
      if (idx !== undefined) indices.push(idx);
    }
    for (const key of pinnedKeys) {
      const idx = flattened.indexByEntryKey.get(key);
      if (idx !== undefined) indices.push(idx);
    }
    if (flattened.createIndex >= 0) indices.push(flattened.createIndex);
    return indices;
  }, [flattened.indexByEntryKey, flattened.createIndex, focusedKey, pendingFocus, pinnedKeys]);

  const estimatedSize = coarse ? COARSE_ROW_HEIGHT : ESTIMATED_ROW_HEIGHT;
  const virtualizer = useVirtualList({
    count: flattened.rows.length,
    getScrollElement: () => scrollElementRef?.current ?? null,
    estimateSize: () => estimatedSize,
    getItemKey: (index) => flattened.rows[index]?.key ?? index,
    overscan: TREE_OVERSCAN,
    scrollMargin,
    pinnedIndices,
  });

  const scrollToKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByEntryKey.get(key);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align });
    },
    [flattened.indexByEntryKey, virtualizer],
  );

  const focusKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByEntryKey.get(key);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align });
      focusSeq.current += 1;
      setPendingFocus({ key, align, seq: focusSeq.current });
    },
    [flattened.indexByEntryKey, virtualizer],
  );

  useImperativeHandle(handleRef, () => ({ focusKey, scrollToKey }), [focusKey, scrollToKey]);

  // Complete programmatic focus once the target row is in the flattened list and mounted.
  useLayoutEffect(() => {
    if (!pendingFocus) return;
    const idx = flattened.indexByEntryKey.get(pendingFocus.key);
    if (idx === undefined) return;
    virtualizer.scrollToIndex(idx, { align: pendingFocus.align });
    const selector = `[data-entry-key="${CSS.escape(pendingFocus.key)}"]`;
    const tryFocus = () => {
      const el = listRef.current?.querySelector<HTMLElement>(selector);
      if (!el) return false;
      el.focus({ preventScroll: true });
      setFocusedKey(pendingFocus.key);
      setPendingFocus(null);
      return true;
    };
    if (tryFocus()) return;
    const frame = requestAnimationFrame(() => {
      if (!tryFocus()) {
        requestAnimationFrame(() => {
          tryFocus();
          setPendingFocus(null);
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus, flattened.indexByEntryKey, virtualizer]);

  // Scroll newly created inline row into view so its auto-focused input is visible.
  useEffect(() => {
    if (flattened.createIndex >= 0) {
      virtualizer.scrollToIndex(flattened.createIndex, { align: "auto" });
    }
  }, [flattened.createIndex, virtualizer]);

  // Scroll the active document into view when it changes and its ancestors have been revealed.
  useEffect(() => {
    const docId = env.activeDocumentId;
    if (!docId) {
      lastRevealedDoc.current = null;
      return;
    }
    if (lastRevealedDoc.current === docId) return;
    const idx = flattened.indexByDocumentId.get(docId);
    if (idx === undefined) return;
    lastRevealedDoc.current = docId;
    virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [env.activeDocumentId, flattened.indexByDocumentId, virtualizer]);

  // Register full flattened order with selection so Shift+click, drag, and bulk menu actions work across unmounted rows.
  const draftId = shell?.showing === "draft" ? shell.draftId : undefined;
  const selectionDataRef = useRef({ flattened, env, draftId, scrollToKey });
  selectionDataRef.current = { flattened, env, draftId, scrollToKey };
  useEffect(() => {
    if (!selection) return;
    const source: VirtualSelectionSource = {
      order() {
        const keys: string[] = [];
        for (const row of selectionDataRef.current.flattened.rows) {
          if (isFocusableRow(row)) keys.push(row.entryKey);
        }
        return keys;
      },
      entry(key) {
        const { flattened: cur, env: curEnv, draftId: curDraft } = selectionDataRef.current;
        const idx = cur.indexByEntryKey.get(key);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        if (!row || !isFocusableRow(row)) return null;
        const node = row.kind === "dir" ? row.dir : row.file;
        const active = row.kind === "file" && row.file.documentId === curEnv.activeDocumentId;
        return {
          entry: buildDragEntry(node, curEnv.scheme, curEnv.owner, curDraft),
          active,
        };
      },
      grant(key) {
        const { flattened: cur, env: curEnv, draftId: curDraft } = selectionDataRef.current;
        const idx = cur.indexByEntryKey.get(key);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        if (!row || !isFocusableRow(row)) return null;
        const node = row.kind === "dir" ? row.dir : row.file;
        const actions = entryActions(
          curEnv.capabilities,
          curEnv.creation?.request,
          undefined,
          node.kind === "dir" && Boolean(curEnv.onExtractToSpace),
          Boolean(curEnv.editCopy?.(node)),
        );
        const grants = SELECTION_GRANTS.filter((grant) => actions.includes(grant));
        const list = curEnv.scheme === "home" ? "account" : "project";
        return {
          entry: buildDragEntry(node, curEnv.scheme, curEnv.owner, curDraft),
          grants,
          list,
        };
      },
      openKey() {
        const { flattened: cur, env: curEnv } = selectionDataRef.current;
        if (!curEnv.activeDocumentId) return null;
        const idx = cur.indexByDocumentId.get(curEnv.activeDocumentId);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        return row && isFocusableRow(row) ? row.entryKey : null;
      },
      scrollTo(key) {
        selectionDataRef.current.scrollToKey(key, "auto");
      },
    };
    return selection.registerSource(source);
  }, [selection]);

  // Determine the single roving tabIndex=0 treeitem.
  const tabStopKey = useMemo(() => {
    if (focusedKey && flattened.indexByEntryKey.has(focusedKey)) return focusedKey;
    if (env.activeDocumentId) {
      const idx = flattened.indexByDocumentId.get(env.activeDocumentId);
      if (idx !== undefined) {
        const row = flattened.rows[idx];
        if (row && isFocusableRow(row)) return row.entryKey;
      }
    }
    const first = flattened.rows.find(isFocusableRow);
    return first?.entryKey ?? null;
  }, [
    focusedKey,
    flattened.indexByEntryKey,
    flattened.indexByDocumentId,
    flattened.rows,
    env.activeDocumentId,
  ]);

  const moveFocusToIndex = useCallback(
    (index: number) => {
      const row = flattened.rows[index];
      if (!row || !isFocusableRow(row)) return;
      focusKey(row.entryKey, "auto");
    },
    [flattened.rows, focusKey],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || isTextField(event.target)) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
      const rowEl = target.closest<HTMLElement>("[data-index]");
      const currentIndex = rowEl ? Number(rowEl.dataset.index) : -1;
      if (currentIndex < 0 || currentIndex >= flattened.rows.length) return;
      const currentRow = flattened.rows[currentIndex];
      if (!currentRow) return;

      if (event.key === "ArrowDown") {
        for (let i = currentIndex + 1; i < flattened.rows.length; i += 1) {
          const candidate = flattened.rows[i];
          if (candidate && isFocusableRow(candidate)) {
            event.preventDefault();
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "ArrowUp") {
        for (let i = currentIndex - 1; i >= 0; i -= 1) {
          const candidate = flattened.rows[i];
          if (candidate && isFocusableRow(candidate)) {
            event.preventDefault();
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "Home") {
        const first = flattened.rows.findIndex(isFocusableRow);
        if (first >= 0) {
          event.preventDefault();
          moveFocusToIndex(first);
        }
        return;
      }
      if (event.key === "End") {
        for (let i = flattened.rows.length - 1; i >= 0; i -= 1) {
          const candidate = flattened.rows[i];
          if (candidate && isFocusableRow(candidate)) {
            event.preventDefault();
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "ArrowRight") {
        if (currentRow.kind === "dir") {
          event.preventDefault();
          if (!currentRow.isOpen) {
            env.toggleEntry(currentRow.dir.entryId);
          } else {
            const next = flattened.rows[currentIndex + 1];
            if (next && next.parentIndex === currentIndex && isFocusableRow(next)) {
              moveFocusToIndex(currentIndex + 1);
            }
          }
        }
        return;
      }
      if (event.key === "ArrowLeft") {
        if (currentRow.kind === "dir" && currentRow.isOpen) {
          event.preventDefault();
          env.toggleEntry(currentRow.dir.entryId);
        } else if (currentRow.parentIndex >= 0) {
          event.preventDefault();
          moveFocusToIndex(currentRow.parentIndex);
        }
      }
    },
    [flattened.rows, env, moveFocusToIndex],
  );

  const onFocus = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const item = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-entry-key]");
    const key = item?.getAttribute("data-entry-key");
    if (key) setFocusedKey(key);
  }, []);

  const onBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setFocusedKey(null);
  }, []);

  const copiesNotSent = copies?.notSent ?? false;

  const renderItem = useCallback(
    (virtualItem: { index: number }) => {
      const row = flattened.rows[virtualItem.index];
      if (!row) return null;
      const isTabStop = isFocusableRow(row) && row.entryKey === tabStopKey;
      return (
        <FlatTreeRowView
          row={row}
          isTabStop={isTabStop}
          copiesNotSent={copiesNotSent}
          onPinChange={onPinChange}
        />
      );
    },
    [flattened.rows, tabStopKey, copiesNotSent, onPinChange],
  );

  return (
    <VirtualList
      ref={listRef}
      virtualizer={virtualizer}
      role="tree"
      aria-label={label}
      aria-multiselectable="true"
      onKeyDown={onKeyDown}
      onFocus={onFocus}
      onBlur={onBlur}
      backdrop={
        <TreeDropBackdrop
          folderRanges={flattened.folderRanges}
          virtualizer={virtualizer}
          scrollMargin={scrollMargin}
          estimatedSize={estimatedSize}
        />
      }
      renderItem={renderItem}
    />
  );
}

function TreeDropBackdrop({
  folderRanges,
  virtualizer,
  scrollMargin,
  estimatedSize,
}: {
  folderRanges: ReadonlyMap<string, FolderRange>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollMargin: number;
  estimatedSize: number;
}) {
  const over = useTreeDropOver();
  if (!over || over.refused || over.position) return null;
  const range = folderRanges.get(over.key);
  if (!range) return null;
  const first = virtualizer.measurementsCache[range.startIndex];
  const last = virtualizer.measurementsCache[range.endIndex];
  const top =
    (first ? first.start : scrollMargin + range.startIndex * estimatedSize) - scrollMargin;
  const bottom =
    (last ? last.end : scrollMargin + (range.endIndex + 1) * estimatedSize) - scrollMargin;
  return (
    <div
      aria-hidden
      className={cn("pointer-events-none absolute inset-x-0 -z-10 rounded-md", role.dropTarget)}
      style={{ top, height: Math.max(0, bottom - top) }}
    />
  );
}

function IndentGuides({ depth }: { depth: number }) {
  if (depth <= 0) return null;
  const guides: ReactNode[] = [];
  for (let level = 0; level < depth; level += 1) {
    guides.push(
      <span
        key={level}
        aria-hidden
        className="pointer-events-none absolute inset-y-0 z-10 border-l border-border-subtle"
        style={{ left: contentInset(level) + 8 }}
      />,
    );
  }
  return <>{guides}</>;
}

const FlatTreeRowView = memo(function FlatTreeRowView({
  row,
  isTabStop,
  copiesNotSent,
  onPinChange,
}: {
  row: FlatTreeRow;
  isTabStop: boolean;
  copiesNotSent: boolean;
  onPinChange: (entryKey: string, pinned: boolean) => void;
}) {
  const env = useTreeEnv();
  return (
    <div className="relative">
      <IndentGuides depth={row.depth} />
      {row.kind === "gone" ? (
        <ListRow
          depth={row.depth}
          gone
          icon={row.row.kind === "folder" ? Folder : fileKindIcon(row.row.name)}
          title={row.row.name}
          notice={env.notices.word(row.goneKey)}
        />
      ) : row.kind === "pending" ? (
        <PendingTreeRow row={row.row} depth={row.depth} />
      ) : row.kind === "copy" ? (
        <CopyRowItem record={row.record} depth={row.depth} notSent={copiesNotSent} />
      ) : row.kind === "create" ? (
        <CreateRow
          kind={row.createKind}
          parentId={row.parentId}
          parent={row.parentPath}
          depth={row.depth}
        />
      ) : row.kind === "dir" ? (
        <DirRow
          dir={row.dir}
          depth={row.depth}
          parent={row.parent}
          nested={false}
          treeItem={{
            level: row.ariaLevel,
            posInSet: row.ariaPosInSet,
            setSize: row.ariaSetSize,
            tabIndex: isTabStop ? 0 : -1,
          }}
          onPinChange={onPinChange}
        />
      ) : (
        <FileRow
          file={row.file}
          depth={row.depth}
          parent={row.parent}
          treeItem={{
            level: row.ariaLevel,
            posInSet: row.ariaPosInSet,
            setSize: row.ariaSetSize,
            tabIndex: isTabStop ? 0 : -1,
          }}
          onPinChange={onPinChange}
        />
      )}
    </div>
  );
});

type TreeItemAria = {
  level: number;
  posInSet: number;
  setSize: number;
  tabIndex: number;
};

const FILE_EDGE_BAND = 1 / 3;
const FOLDER_EDGE_BAND = 1 / 4;

function DirRow({
  dir,
  depth,
  parent,
  nested = true,
  treeItem,
  onPinChange,
}: {
  dir: TreeDirectory;
  depth: number;
  parent: DropFolder | null;
  nested?: boolean;
  treeItem?: TreeItemAria;
  onPinChange?: (entryKey: string, pinned: boolean) => void;
}) {
  const env = useTreeEnv();
  const folder: DropFolder = {
    entryId: dir.entryId,
    path: dir.path,
    uri: dir.uri,
    name: dir.name,
  };
  const interaction = useEntryInteraction({
    projectId: env.projectId,
    node: dir,
    owner: env.owner,
    scheme: env.scheme,
    capabilities: env.capabilities,
    create: env.creation?.request,
    onRequestDelete: env.onRequestDelete,
    onEditCopy: env.editCopy?.(dir) ?? undefined,
    onExtractToSpace:
      env.onExtractToSpace && visibleMountedPath(dir.path.replace(/^\/+/, ""))
        ? env.onExtractToSpace
        : undefined,
    arriving: env.creation?.createdFolder === dir.entryId,
    onArrived: () => env.creation?.setCreatedFolder(null),
    importHere: env.importHere
      ? {
          folders: env.importHere.folders,
          start: (kind) => env.importHere?.start(folder, kind),
        }
      : undefined,
  });
  const pinned = interaction.renaming || interaction.picker.open;
  const entryKey = `folder:${dir.entryId}`;
  useEffect(() => {
    if (!onPinChange) return;
    if (pinned) onPinChange(entryKey, true);
    return () => {
      if (pinned) onPinChange(entryKey, false);
    };
  }, [onPinChange, entryKey, pinned]);

  const isOpen = env.isExpanded(dir.entryId);
  const drop = useTreeDropTarget(
    { scheme: env.scheme, treeRootId: env.tree.root.entryId, folder },
    {
      reveal: () => !env.isExpanded(dir.entryId) && env.toggleEntry(dir.entryId),
      edges: { folder: parent, siblingId: dir.entryId, band: FOLDER_EDGE_BAND, after: !isOpen },
      subscribeState: nested,
    },
  );
  const row = useEntryRow(interaction.entry, { active: false });
  if (interaction.renaming) {
    return (
      <RenameRow options={interaction.rename} depth={depth} icon={isOpen ? FolderOpen : Folder} />
    );
  }

  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
  const controlProps = treeItem
    ? {
        ...selectionProps,
        role: "treeitem" as const,
        "aria-level": treeItem.level,
        "aria-posinset": treeItem.posInSet,
        "aria-setsize": treeItem.setSize,
        "aria-expanded": isOpen,
        "aria-selected": row.selected,
        tabIndex: treeItem.tabIndex,
      }
    : { ...row.rowProps, "aria-expanded": isOpen };

  const content = (
    <>
      <InsertionLine edge={drop.edge} inset={contentInset(depth)} />
      <EntryDestinationPicker {...interaction.picker}>
        <ListRow
          ref={interaction.controlRef}
          depth={depth}
          icon={isOpen ? FolderOpen : Folder}
          title={dir.name}
          suffix={dir.suffix}
          onOpen={() => {
            if (env.creation?.creating) env.creation.done();
            env.creation?.placeAt(isOpen ? parentContextEntryPath(dir.path) : dir.path);
            env.toggleEntry(dir.entryId);
          }}
          selected={row.selected}
          controlProps={controlProps}
          frameProps={drop.dropProps}
          menu={interaction.menu}
          revealActions
          notice={env.notices.word(dir.entryId) ?? env.folderEnd?.(dir, isOpen)}
          trailing={env.changed?.has(dir.entryId) ? <DraftChangeMark /> : null}
        />
      </EntryDestinationPicker>
    </>
  );

  if (!nested) return content;

  return (
    <DropRegion state={drop.dropState} flush>
      {content}
      {isOpen ? (
        <TreeGroup depth={depth + 1}>
          <TreeChildren
            parentId={dir.entryId}
            parentPath={dir.path}
            depth={depth + 1}
            parent={folder}
          />
        </TreeGroup>
      ) : null}
    </DropRegion>
  );
}

function PendingTreeRow({ row, depth }: { row: PendingRow; depth: number }) {
  const reveal = useRevealImport();
  const element = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    element.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <ListRow
      ref={element}
      depth={depth}
      icon={Folder}
      title={<span className={role.secondary}>{row.name}</span>}
      onOpen={() => reveal?.(row.importId)}
      trailing={
        <>
          <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          <span className="sr-only">
            <Trans>Import in progress. Show activity</Trans>
          </span>
        </>
      }
    />
  );
}

function FileRow({
  file,
  depth,
  parent,
  treeItem,
  onPinChange,
}: {
  file: TreeFile;
  depth: number;
  parent: DropFolder | null;
  treeItem?: TreeItemAria;
  onPinChange?: (entryKey: string, pinned: boolean) => void;
}) {
  const env = useTreeEnv();
  const drop = useTreeDropTarget(
    { scheme: env.scheme, treeRootId: env.tree.root.entryId, folder: parent },
    {
      edges: { folder: parent, siblingId: file.entryId, band: FILE_EDGE_BAND, after: true },
      subscribeState: false,
    },
  );
  const interaction = useEntryInteraction({
    projectId: env.projectId,
    node: file,
    owner: env.owner,
    scheme: env.scheme,
    capabilities: env.capabilities,
    onRequestDelete: env.onRequestDelete,
    onEditCopy: env.editCopy?.(file) ?? undefined,
  });
  const pinned = interaction.renaming || interaction.picker.open;
  const entryKey = `file:${file.entryId}`;
  useEffect(() => {
    if (!onPinChange) return;
    if (pinned) onPinChange(entryKey, true);
    return () => {
      if (pinned) onPinChange(entryKey, false);
    };
  }, [onPinChange, entryKey, pinned]);

  const active = file.documentId === env.activeDocumentId;
  const row = useEntryRow(interaction.entry, { active });
  if (interaction.renaming) {
    return <RenameRow options={interaction.rename} depth={depth} icon={fileKindIcon(file)} />;
  }

  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
  const controlProps = treeItem
    ? {
        ...selectionProps,
        role: "treeitem" as const,
        "aria-level": treeItem.level,
        "aria-posinset": treeItem.posInSet,
        "aria-setsize": treeItem.setSize,
        "aria-selected": row.selected,
        tabIndex: treeItem.tabIndex,
      }
    : row.rowProps;

  return (
    <EntryDestinationPicker {...interaction.picker}>
      <InsertionLine edge={drop.edge} inset={contentInset(depth)} />
      <ListRow
        ref={interaction.controlRef}
        depth={depth}
        icon={fileKindIcon(file)}
        title={file.name}
        suffix={file.suffix}
        meta={env.meta?.(file)}
        crossedOut={env.crossedOut?.(file)}
        onOpen={() => env.onSelectFile(env.scheme, file)}
        current={active && "page"}
        selected={row.selected}
        controlProps={controlProps}
        frameProps={drop.dropProps}
        menu={interaction.menu}
        revealActions
        notice={env.notices.word(file.entryId)}
        trailing={env.changed?.has(file.documentId) ? <DraftChangeMark /> : null}
      />
    </EntryDestinationPicker>
  );
}

function DraftChangeMark() {
  return (
    <span className="mx-1 size-1.5 shrink-0 rounded-full bg-primary">
      <span className="sr-only">
        <Trans>, changed in the draft</Trans>
      </span>
    </span>
  );
}

function RenameRow({
  options,
  depth,
  icon,
}: {
  options: Parameters<typeof useRenameEntryForm>[0];
  depth: number;
  icon: LucideIcon;
}) {
  const env = useTreeEnv();
  const form = useRenameEntryForm({ ...options, list: env.tree.list });
  return (
    <ListRowField depth={depth} icon={icon}>
      <EntryNameField form={form} label={t`Rename`} />
    </ListRowField>
  );
}

function CreateRow({
  kind,
  parentId,
  parent,
  depth,
}: {
  kind: ContextCreateKind;
  parentId: string;
  parent: string;
  depth: number;
}) {
  const env = useTreeEnv();
  const creation = env.creation;
  if (!creation) throw new Error("Create row requires creation capability");
  const [opener] = useState(() => document.activeElement);
  const form = useCreateEntryForm({
    projectId: env.projectId,
    scheme: env.scheme,
    kind,
    parentId,
    parent,
    tree: env.tree,
    onDone: creation.done,
    onCancel: () => {
      creation.done();
      if (opener instanceof HTMLElement) focusWhenFree(opener);
    },
    onCreated: kind === "file" ? creation.createdFile : creation.setCreatedFolder,
  });
  return (
    <ListRowField depth={depth} icon={form.icon}>
      <EntryNameField form={form} label={form.placeholder} placeholder={form.placeholder} />
    </ListRowField>
  );
}
