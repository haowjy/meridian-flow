import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { visibleMountedPath } from "@meridian/contracts/address";
import type { ContextOwner, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import type { Virtualizer } from "@tanstack/react-virtual";
import { Folder, FolderOpen, LoaderCircle, type LucideIcon } from "lucide-react";
import {
  createContext,
  type KeyboardEvent,
  memo,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useDriverSnapshot } from "@/client/commands/driver-context";
import { contentInset, ListRow, ListRowField } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import {
  scrollVirtualItemIntoView,
  useScrollContainer,
  useVirtualList,
  VirtualList,
} from "@/components/ui/virtual-list";
import type { TreeDirectory, TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { useRevealImport } from "@/features/import/ImportProvider";
import type { ImportedTree, PendingRow } from "@/features/import/tree-rows";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { focusWhenFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { useShellTreeVersion } from "../tree-version";
import { CopyRowItem } from "./CopyRows";
import type { ContextCreateKind } from "./context-create-kind";
import { parentContextEntryPath } from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { EntryDestinationPicker } from "./EntryDestinationPicker";
import { EntryNameField } from "./EntryNameField";
import { buildDragEntry, type DragEntry } from "./entry-drag/entry";
import {
  type SelectionGrant,
  useOptionalEntrySelection,
  type VirtualSelectionSource,
} from "./entry-drag/selection";
import { useEntryRow } from "./entry-drag/use-entry-row";
import {
  type DropFolder,
  type FlatTreeRow,
  type FolderRange,
  flattenTreeSections,
  isNavigableRow,
  isSelectableRow,
  type TreeItemAria,
  type TreeSection,
} from "./flatten-tree";
import { InsertionLine } from "./tree-drop/DropRegion";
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

function useTreeEnv(): TreeEnv {
  const env = useContext(TreeEnvContext);
  if (!env) throw new Error("Tree rows require a scheme environment");
  return env;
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

export function VirtualContextTree({
  sections,
  label,
  handleRef,
}: {
  sections: readonly TreeSection[];
  label: string;
  handleRef?: Ref<VirtualTreeHandle>;
}) {
  const scrollRef = useScrollContainer();
  const { records: copyRecords, notSent: copiesNotSent } = useDriverSnapshot();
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
    () => flattenTreeSections({ sections, copyRecords }),
    [sections, copyRecords],
  );

  // Measure vertical offset below any preceding content inside the shared scroll container,
  // skipping trailing siblings (such as Uploads below Scratch in ChatFilesMenu).
  useLayoutEffect(() => {
    const scroller = scrollRef?.current;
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
    let node: HTMLElement | null = list;
    while (node && node !== scroller) {
      const parentEl: HTMLElement | null = node.parentElement;
      if (!parentEl) break;
      let prev = node.previousElementSibling;
      while (prev) {
        observer.observe(prev);
        prev = prev.previousElementSibling;
      }
      node = parentEl;
    }
    return () => observer.disconnect();
  }, [scrollRef]);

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
      const idx = flattened.indexByFocusKey.get(focusedKey);
      if (idx !== undefined) indices.push(idx);
    }
    if (pendingFocus) {
      const idx = flattened.indexByFocusKey.get(pendingFocus.key);
      if (idx !== undefined) indices.push(idx);
    }
    for (const key of pinnedKeys) {
      const idx = flattened.indexByEntryKey.get(key);
      if (idx !== undefined) indices.push(idx);
    }
    if (flattened.createIndex >= 0) indices.push(flattened.createIndex);
    for (const idx of flattened.pinnedCustomIndices) indices.push(idx);
    return indices;
  }, [
    flattened.indexByFocusKey,
    flattened.indexByEntryKey,
    flattened.createIndex,
    flattened.pinnedCustomIndices,
    focusedKey,
    pendingFocus,
    pinnedKeys,
  ]);

  const estimatedSize = coarse ? COARSE_ROW_HEIGHT : ESTIMATED_ROW_HEIGHT;
  const virtualizer = useVirtualList({
    count: flattened.rows.length,
    getScrollElement: () => scrollRef?.current ?? null,
    estimateSize: () => estimatedSize,
    getItemKey: (index) => flattened.rows[index]?.key ?? index,
    overscan: TREE_OVERSCAN,
    scrollMargin,
    pinnedIndices,
  });

  const scrollToKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByFocusKey.get(key);
      if (idx !== undefined) scrollVirtualItemIntoView(virtualizer, idx, align);
    },
    [flattened.indexByFocusKey, virtualizer],
  );

  const focusKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByFocusKey.get(key);
      if (idx !== undefined) scrollVirtualItemIntoView(virtualizer, idx, align);
      focusSeq.current += 1;
      setPendingFocus({ key, align, seq: focusSeq.current });
    },
    [flattened.indexByFocusKey, virtualizer],
  );

  useImperativeHandle(handleRef, () => ({ focusKey, scrollToKey }), [focusKey, scrollToKey]);

  // Complete programmatic focus once the target row is in the flattened list and mounted.
  useLayoutEffect(() => {
    if (!pendingFocus) return;
    const idx = flattened.indexByFocusKey.get(pendingFocus.key);
    if (idx === undefined) return;
    scrollVirtualItemIntoView(virtualizer, idx, pendingFocus.align);
    const selector = `[data-tree-focus-key="${CSS.escape(pendingFocus.key)}"]`;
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
      scrollVirtualItemIntoView(virtualizer, idx, pendingFocus.align);
      if (!tryFocus()) {
        requestAnimationFrame(() => {
          scrollVirtualItemIntoView(virtualizer, idx, pendingFocus.align);
          tryFocus();
          setPendingFocus(null);
        });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [pendingFocus, flattened.indexByFocusKey, virtualizer]);

  // Scroll newly created inline row into view so its auto-focused input is visible.
  useEffect(() => {
    if (flattened.createIndex >= 0) {
      scrollVirtualItemIntoView(virtualizer, flattened.createIndex, "auto");
    }
  }, [flattened.createIndex, virtualizer]);

  const activeDocKey = useMemo(() => {
    const active = sections.find((section) => section.tree?.env.activeDocumentId);
    const docId = active?.tree?.env.activeDocumentId;
    return active && docId ? `${active.id}:${docId}` : null;
  }, [sections]);

  // Scroll the active document into view when it changes and its ancestors have been revealed.
  useEffect(() => {
    if (!activeDocKey) {
      lastRevealedDoc.current = null;
      return;
    }
    if (lastRevealedDoc.current === activeDocKey) return;
    const idx = flattened.indexByDocumentKey.get(activeDocKey);
    if (idx === undefined) return;
    lastRevealedDoc.current = activeDocKey;
    scrollVirtualItemIntoView(virtualizer, idx, "auto");
  }, [activeDocKey, flattened.indexByDocumentKey, virtualizer]);

  // Register full flattened order with selection so Shift+click, drag, and bulk menu actions work across unmounted rows.
  const draftId = shell?.showing === "draft" ? shell.draftId : undefined;
  const selectionDataRef = useRef({ flattened, activeDocKey, draftId, scrollToKey });
  selectionDataRef.current = { flattened, activeDocKey, draftId, scrollToKey };
  useEffect(() => {
    if (!selection) return;
    const source: VirtualSelectionSource = {
      order() {
        const keys: string[] = [];
        for (const row of selectionDataRef.current.flattened.rows) {
          if (isSelectableRow(row)) keys.push(row.entryKey);
        }
        return keys;
      },
      entry(key) {
        const { flattened: cur, draftId: curDraft } = selectionDataRef.current;
        const idx = cur.indexByEntryKey.get(key);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        if (!row || !isSelectableRow(row)) return null;
        const curEnv = row.env;
        const node = row.kind === "dir" ? row.dir : row.file;
        const active = row.kind === "file" && row.file.documentId === curEnv.activeDocumentId;
        return {
          entry: buildDragEntry(node, curEnv.scheme, curEnv.owner, curDraft),
          active,
        };
      },
      grant(key) {
        const { flattened: cur, draftId: curDraft } = selectionDataRef.current;
        const idx = cur.indexByEntryKey.get(key);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        if (!row || !isSelectableRow(row)) return null;
        const curEnv = row.env;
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
        const { flattened: cur, activeDocKey: curActive } = selectionDataRef.current;
        if (!curActive) return null;
        const idx = cur.indexByDocumentKey.get(curActive);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        return row && isSelectableRow(row) ? row.entryKey : null;
      },
      scrollTo(key) {
        selectionDataRef.current.scrollToKey(key, "auto");
      },
    };
    return selection.registerSource(source);
  }, [selection]);

  // Determine the single roving tabIndex=0 treeitem.
  const tabStopKey = useMemo(() => {
    if (focusedKey && flattened.indexByFocusKey.has(focusedKey)) return focusedKey;
    if (activeDocKey) {
      const idx = flattened.indexByDocumentKey.get(activeDocKey);
      if (idx !== undefined) {
        const row = flattened.rows[idx];
        if (row && isNavigableRow(row)) return row.focusKey;
      }
    }
    const first = flattened.rows.find(isNavigableRow);
    return first?.focusKey ?? null;
  }, [
    focusedKey,
    flattened.indexByFocusKey,
    flattened.indexByDocumentKey,
    flattened.rows,
    activeDocKey,
  ]);

  const moveFocusToIndex = useCallback(
    (index: number) => {
      const row = flattened.rows[index];
      if (!row || !isNavigableRow(row)) return;
      focusKey(row.focusKey, "auto");
    },
    [flattened.rows, focusKey],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || isTextField(event.target)) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target)) return;
      if (!target.closest("[data-tree-focus-key]")) return;
      const rowEl = target.closest<HTMLElement>("[data-index]");
      const currentIndex = rowEl ? Number(rowEl.dataset.index) : -1;
      if (currentIndex < 0 || currentIndex >= flattened.rows.length) return;
      const currentRow = flattened.rows[currentIndex];
      if (!currentRow || !isNavigableRow(currentRow)) return;

      if (event.key === "ArrowDown") {
        for (let i = currentIndex + 1; i < flattened.rows.length; i += 1) {
          const candidate = flattened.rows[i];
          if (candidate && isNavigableRow(candidate)) {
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
          if (candidate && isNavigableRow(candidate)) {
            event.preventDefault();
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "Home") {
        const first = flattened.rows.findIndex(isNavigableRow);
        if (first >= 0) {
          event.preventDefault();
          moveFocusToIndex(first);
        }
        return;
      }
      if (event.key === "End") {
        for (let i = flattened.rows.length - 1; i >= 0; i -= 1) {
          const candidate = flattened.rows[i];
          if (candidate && isNavigableRow(candidate)) {
            event.preventDefault();
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "ArrowRight") {
        if (currentRow.kind === "section" || currentRow.kind === "dir") {
          event.preventDefault();
          if (!currentRow.isOpen) {
            if (currentRow.kind === "section") currentRow.onToggle();
            else currentRow.env.toggleEntry(currentRow.dir.entryId);
          } else {
            for (let i = currentIndex + 1; i < flattened.rows.length; i += 1) {
              const candidate = flattened.rows[i];
              if (!candidate || candidate.depth <= currentRow.depth) break;
              if (isNavigableRow(candidate)) {
                moveFocusToIndex(i);
                break;
              }
            }
          }
        }
        return;
      }
      if (event.key === "ArrowLeft") {
        if (currentRow.kind === "section" && currentRow.isOpen) {
          event.preventDefault();
          currentRow.onToggle();
        } else if (currentRow.kind === "dir" && currentRow.isOpen) {
          event.preventDefault();
          currentRow.env.toggleEntry(currentRow.dir.entryId);
        } else if (currentRow.parentIndex >= 0) {
          event.preventDefault();
          moveFocusToIndex(currentRow.parentIndex);
        }
      }
    },
    [flattened.rows, moveFocusToIndex],
  );

  const onFocus = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const item = (event.target as HTMLElement | null)?.closest<HTMLElement>(
      "[data-tree-focus-key]",
    );
    const key = item?.getAttribute("data-tree-focus-key");
    if (key) setFocusedKey(key);
  }, []);

  const onBlur = useCallback((event: React.FocusEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setFocusedKey(null);
  }, []);

  const renderItem = useCallback(
    (virtualItem: { index: number }) => {
      const row = flattened.rows[virtualItem.index];
      if (!row) return null;
      const isTabStop = isNavigableRow(row) && row.focusKey === tabStopKey;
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
  if (row.kind === "custom") {
    return (
      // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA group inside role="tree", not a form fieldset.
      <div role="group">{row.render()}</div>
    );
  }
  if (row.kind === "section") {
    return (
      <div className="relative">
        <IndentGuides depth={row.depth} />
        {row.render({
          treeItem: {
            level: row.ariaLevel,
            posInSet: row.ariaPosInSet,
            setSize: row.ariaSetSize,
            tabIndex: isTabStop ? 0 : -1,
          },
          focusKey: row.focusKey,
        })}
      </div>
    );
  }
  return (
    <TreeEnvContext.Provider value={row.env}>
      <div className="relative">
        <IndentGuides depth={row.depth} />
        {row.kind === "gone" ? (
          <ListRow
            depth={row.depth}
            gone
            icon={row.row.kind === "folder" ? Folder : fileKindIcon(row.row.name)}
            title={row.row.name}
            notice={row.env.notices.word(row.goneKey)}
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
    </TreeEnvContext.Provider>
  );
});

const FILE_EDGE_BAND = 1 / 3;
const FOLDER_EDGE_BAND = 1 / 4;

function DirRow({
  dir,
  depth,
  parent,
  treeItem,
  onPinChange,
}: {
  dir: TreeDirectory;
  depth: number;
  parent: DropFolder | null;
  treeItem: TreeItemAria;
  onPinChange: (entryKey: string, pinned: boolean) => void;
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
      subscribeState: false,
    },
  );
  const row = useEntryRow(interaction.entry, { active: false });
  if (interaction.renaming) {
    return (
      <RenameRow options={interaction.rename} depth={depth} icon={isOpen ? FolderOpen : Folder} />
    );
  }

  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
  const controlProps = {
    ...selectionProps,
    "data-tree-focus-key": entryKey,
    role: "treeitem" as const,
    "aria-level": treeItem.level,
    "aria-posinset": treeItem.posInSet,
    "aria-setsize": treeItem.setSize,
    "aria-expanded": isOpen,
    "aria-selected": row.selected,
    tabIndex: treeItem.tabIndex,
  };

  return (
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
  treeItem: TreeItemAria;
  onPinChange: (entryKey: string, pinned: boolean) => void;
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
  const controlProps = {
    ...selectionProps,
    "data-tree-focus-key": entryKey,
    role: "treeitem" as const,
    "aria-level": treeItem.level,
    "aria-posinset": treeItem.posInSet,
    "aria-setsize": treeItem.setSize,
    "aria-selected": row.selected,
    tabIndex: treeItem.tabIndex,
  };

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
