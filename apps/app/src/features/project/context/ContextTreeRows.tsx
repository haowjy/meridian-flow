import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyTreeEntry, visibleMountedPath } from "@meridian/contracts/address";
import type { ContextOwner, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import type { Virtualizer } from "@tanstack/react-virtual";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  LoaderCircle,
  type LucideIcon,
  Pencil,
  StickyNote,
} from "lucide-react";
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
import { triggerDocumentOriginalDownload } from "@/client/api/document-originals-api";
import { useDriverSnapshot } from "@/client/commands/driver-context";
import { useProjectOriginals } from "@/client/query/useProjectOriginals";
import { contentInset, ListRow, ListRowField } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import type { RowMenu, RowMenuEntry } from "@/components/ui/row-menu";
import { useScrollContainer, useVirtualList, VirtualList } from "@/components/ui/virtual-list";
import type { TreeDirectory, TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { useRevealImport } from "@/features/import/ImportProvider";
import type { ImportedTree, PendingRow } from "@/features/import/tree-rows";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { focusWhenFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import type { DocNoteItem } from "../note-popout/note-links";
import { useShellTreeVersion } from "../tree-version";
import { CopyRowItem } from "./CopyRows";
import type { ContextCreateKind } from "./context-create-kind";
import { fileKindIcon } from "./context-file-icon";
import { EntryDestinationPicker } from "./EntryDestinationPicker";
import { EntryNameField } from "./EntryNameField";
import { buildDragEntry, type DragEntry } from "./entry-drag/entry";
import {
  type SelectionGrant,
  type SelectionSource,
  useOptionalEntrySelection,
} from "./entry-drag/selection";
import { useEntryRow } from "./entry-drag/use-entry-row";
import {
  type DropFolder,
  type FlatTreeRow,
  type FolderRange,
  flattenTree,
  isSelectableRow,
  type TreeItemAria,
} from "./flatten-tree";
import { InsertionLine } from "./tree-drop/DropRegion";
import { useTreeDropOver, useTreeDropTarget } from "./tree-drop/tree-drop";
import { useCreateEntryForm } from "./use-create-entry-form";
import {
  type EntryCapabilities,
  type EntryCreation,
  useEntryInteraction,
} from "./use-entry-interaction";
import { useRenameEntryForm } from "./use-rename-entry-form";
import type { TreeRowFeedback } from "./use-tree-feedback";

export type TreeNotesEnv = {
  notesFor: (docId: string) => readonly DocNoteItem[];
  storedNotesIn: (folderPath: string) => readonly TreeFile[];
  isDocExpanded: (docId: string) => boolean;
  toggleDoc: (docId: string) => void;
  isFolderNotesExpanded: (folderPath: string) => boolean;
  toggleFolderNotes: (folderPath: string) => void;
  openNote: (documentId: string, options?: { fromDocumentId?: string; title?: string }) => void;
  showInFolder: (file: TreeFile) => void;
  createNoteFor?: (file: TreeFile) => void;
};

export type TreeEnv = {
  projectId: string;
  owner: ContextOwner;
  capabilities: EntryCapabilities;
  scheme: ProjectContextTreeScheme;
  activeDocumentId: string | null;
  changed?: ReadonlySet<string> | null;
  changeTooltip?: (id: string) => string | null;
  meta?: (file: TreeFile) => ReactNode;
  crossedOut?: (file: TreeFile) => boolean;
  folderEnd?: (dir: TreeDirectory, open: boolean) => ReactNode;
  notes?: TreeNotesEnv;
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

function useFlattenedSelectionSource(
  flattened: ReturnType<typeof flattenTree>,
  activeDocId: string | null,
  containerRef: React.RefObject<HTMLDivElement | null>,
  scrollToKey?: (key: string, align?: "start" | "auto") => void,
) {
  const registerSource = useOptionalEntrySelection()?.registerSource;
  const shell = useShellTreeVersion();
  const draftId = shell?.showing === "draft" ? shell.draftId : undefined;
  const selectionDataRef = useRef({ flattened, activeDocId, draftId, scrollToKey });
  selectionDataRef.current = { flattened, activeDocId, draftId, scrollToKey };
  useEffect(() => {
    if (!registerSource) return;
    const source: SelectionSource = {
      order() {
        const keys: string[] = [];
        for (const row of selectionDataRef.current.flattened.rows) {
          if (isSelectableRow(row)) keys.push(row.entryKey);
        }
        return keys;
      },
      entry(key) {
        const { flattened: cur, draftId: curDraft } = selectionDataRef.current;
        const idx = cur.indexByFocusKey.get(key);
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
        const idx = cur.indexByFocusKey.get(key);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        if (!row || !isSelectableRow(row)) return null;
        const curEnv = row.env;
        const node = row.kind === "dir" ? row.dir : row.file;
        const grants = SELECTION_GRANTS.filter((grant) => curEnv.capabilities.includes(grant));
        const list = curEnv.scheme === "home" ? "account" : "project";
        return {
          entry: buildDragEntry(node, curEnv.scheme, curEnv.owner, curDraft),
          grants,
          list,
        };
      },
      openKey() {
        const { flattened: cur, activeDocId: curActive } = selectionDataRef.current;
        if (!curActive) return null;
        const idx = cur.indexByDocumentId.get(curActive);
        if (idx === undefined) return null;
        const row = cur.rows[idx];
        return row && isSelectableRow(row) ? row.entryKey : null;
      },
      scrollTo(key) {
        selectionDataRef.current.scrollToKey?.(key, "auto");
      },
      container: () => containerRef.current,
    };
    return registerSource(source);
  }, [registerSource, containerRef]);
}

export function VirtualContextTree({
  env,
  rootId,
  rootPath,
  rootParent = null,
  baseDepth = 0,
  label,
  handleRef,
}: {
  env: TreeEnv;
  rootId: string;
  rootPath: string;
  rootParent?: DropFolder | null;
  baseDepth?: number;
  label: string;
  handleRef?: Ref<VirtualTreeHandle>;
}) {
  const scrollElement = useScrollContainer();
  const { records: copyRecords, notSent: copiesNotSent } = useDriverSnapshot();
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
    () => flattenTree({ env, rootId, rootPath, rootParent, baseDepth, copyRecords }),
    [env, rootId, rootPath, rootParent, baseDepth, copyRecords],
  );

  // The pane's chrome above the tree (a draft's Changes) scrolls with it, so the list starts below it.
  useLayoutEffect(() => {
    const scroller = scrollElement;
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
    for (let node: Element | null = list; node && node !== scroller; node = node.parentElement) {
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling)
        observer.observe(prev);
    }
    return () => observer.disconnect();
  }, [scrollElement]);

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

  const activeDocId =
    env.activeDocumentId && flattened.indexByDocumentId.has(env.activeDocumentId)
      ? env.activeDocumentId
      : null;
  const tabStopIndex =
    (focusedKey ? flattened.indexByFocusKey.get(focusedKey) : undefined) ??
    (activeDocId ? flattened.indexByDocumentId.get(activeDocId) : undefined) ??
    flattened.rows.findIndex(isSelectableRow);

  const pinnedIndices = useMemo(() => {
    const indices: number[] = [];
    // The tree must remain reachable by Tab after focus leaves and its tab stop scrolls away.
    if (tabStopIndex >= 0) indices.push(tabStopIndex);
    if (pendingFocus) {
      const idx = flattened.indexByFocusKey.get(pendingFocus.key);
      if (idx !== undefined) indices.push(idx);
    }
    for (const key of pinnedKeys) {
      const idx = flattened.indexByFocusKey.get(key);
      if (idx !== undefined) indices.push(idx);
    }
    if (flattened.createIndex >= 0) indices.push(flattened.createIndex);
    return indices;
  }, [flattened.indexByFocusKey, flattened.createIndex, tabStopIndex, pendingFocus, pinnedKeys]);

  const estimatedSize = coarse ? COARSE_ROW_HEIGHT : ESTIMATED_ROW_HEIGHT;
  const virtualizer = useVirtualList({
    count: flattened.rows.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => estimatedSize,
    getItemKey: (index) => flattened.rows[index]?.key ?? index,
    overscan: TREE_OVERSCAN,
    scrollMargin,
    pinnedIndices,
  });

  const scrollToKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByFocusKey.get(key);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align });
    },
    [flattened.indexByFocusKey, virtualizer],
  );

  const focusKey = useCallback(
    (key: string, align: "start" | "auto" = "auto") => {
      const idx = flattened.indexByFocusKey.get(key);
      if (idx !== undefined) virtualizer.scrollToIndex(idx, { align });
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
    virtualizer.scrollToIndex(idx, { align: pendingFocus.align });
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
      virtualizer.scrollToIndex(idx, { align: pendingFocus.align });
      if (!tryFocus()) {
        requestAnimationFrame(() => {
          virtualizer.scrollToIndex(idx, { align: pendingFocus.align });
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
      virtualizer.scrollToIndex(flattened.createIndex, { align: "auto" });
    }
  }, [flattened.createIndex, virtualizer]);

  // Scroll the active document into view when it changes and its ancestors have been revealed.
  useEffect(() => {
    if (!activeDocId) {
      lastRevealedDoc.current = null;
      return;
    }
    if (!scrollElement || lastRevealedDoc.current === activeDocId) return;
    const idx = flattened.indexByDocumentId.get(activeDocId);
    if (idx === undefined) return;
    lastRevealedDoc.current = activeDocId;
    virtualizer.scrollToIndex(idx, { align: "auto" });
  }, [activeDocId, flattened.indexByDocumentId, scrollElement, virtualizer]);

  useFlattenedSelectionSource(flattened, activeDocId, listRef, scrollToKey);

  const moveFocusToIndex = useCallback(
    (index: number) => {
      const row = flattened.rows[index];
      if (!row || !isSelectableRow(row)) return;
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
      if (!currentRow || !isSelectableRow(currentRow)) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        for (let i = currentIndex + 1; i < flattened.rows.length; i += 1) {
          const candidate = flattened.rows[i];
          if (candidate && isSelectableRow(candidate)) {
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        for (let i = currentIndex - 1; i >= 0; i -= 1) {
          const candidate = flattened.rows[i];
          if (candidate && isSelectableRow(candidate)) {
            moveFocusToIndex(i);
            return;
          }
        }
        return;
      }
      if (event.key === "Home") {
        const first = flattened.rows.findIndex(isSelectableRow);
        if (first >= 0) {
          event.preventDefault();
          moveFocusToIndex(first);
        }
        return;
      }
      if (event.key === "End") {
        for (let i = flattened.rows.length - 1; i >= 0; i -= 1) {
          const candidate = flattened.rows[i];
          if (candidate && isSelectableRow(candidate)) {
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
            currentRow.env.toggleEntry(currentRow.dir.entryId);
          } else {
            for (let i = currentIndex + 1; i < flattened.rows.length; i += 1) {
              const candidate = flattened.rows[i];
              if (!candidate || candidate.depth <= currentRow.depth) break;
              if (isSelectableRow(candidate)) {
                moveFocusToIndex(i);
                break;
              }
            }
          }
        }
        return;
      }
      if (event.key === "ArrowLeft") {
        if (currentRow.kind === "dir" && currentRow.isOpen) {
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
      const isTabStop = virtualItem.index === tabStopIndex;
      return (
        <FlatTreeRowView
          row={row}
          isTabStop={isTabStop}
          copiesNotSent={copiesNotSent}
          onPinChange={onPinChange}
        />
      );
    },
    [flattened.rows, tabStopIndex, copiesNotSent, onPinChange],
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
          estimatedSize={estimatedSize}
          scrollMargin={scrollMargin}
        />
      }
      renderItem={renderItem}
    />
  );
}

const PlainTreeTabStopContext = createContext<(() => void) | null>(null);

/**
 * Keyboard navigation and roving tabIndex for small, non-virtualized `role="tree"` containers
 * (Attached spaces and Scratch).
 */
export function PlainTreeRoot({ label, children }: { label: string; children: ReactNode }) {
  const rootRef = useRef<HTMLDivElement>(null);

  const syncTabStop = useCallback((preferred?: HTMLElement | null) => {
    const root = rootRef.current;
    if (!root) return;
    const items = Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]'));
    if (items.length === 0) return;
    const stop =
      (preferred && items.includes(preferred) ? preferred : null) ??
      items.find((el) => el.tabIndex === 0) ??
      items.find((el) => el.getAttribute("aria-current") === "page") ??
      items[0];
    for (const item of items) item.tabIndex = item === stop ? 0 : -1;
  }, []);

  // Re-sync whenever top-level children change; nested `PlainContextTree` instances call
  // `syncTabStop` via context when their own rows mount or unmount.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `children` change is the trigger for DOM re-sync.
  useLayoutEffect(() => {
    syncTabStop();
  }, [children, syncTabStop]);

  const onFocus = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      const item = (event.target as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]');
      if (item) syncTabStop(item);
    },
    [syncTabStop],
  );

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || isTextField(event.target)) return;
      const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        '[role="treeitem"]',
      );
      if (!target || !event.currentTarget.contains(target)) return;
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]'),
      );
      const index = items.indexOf(target);
      if (index < 0) return;
      const focusItem = (next: HTMLElement | undefined) => {
        if (!next) return;
        syncTabStop(next);
        next.focus();
      };
      const levelOf = (el: HTMLElement) => Number(el.getAttribute("aria-level") ?? "1");

      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusItem(items[index + 1]);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusItem(items[index - 1]);
      } else if (event.key === "Home") {
        event.preventDefault();
        focusItem(items[0]);
      } else if (event.key === "End") {
        event.preventDefault();
        focusItem(items.at(-1));
      } else if (event.key === "ArrowRight") {
        const expanded = target.getAttribute("aria-expanded");
        if (expanded === "false") {
          event.preventDefault();
          target.click();
        } else if (expanded === "true") {
          const next = items[index + 1];
          if (next && levelOf(next) > levelOf(target)) {
            event.preventDefault();
            focusItem(next);
          }
        }
      } else if (event.key === "ArrowLeft") {
        if (target.getAttribute("aria-expanded") === "true") {
          event.preventDefault();
          target.click();
        } else {
          const currentLevel = levelOf(target);
          for (let i = index - 1; i >= 0; i -= 1) {
            const candidate = items[i];
            if (candidate && levelOf(candidate) < currentLevel) {
              event.preventDefault();
              focusItem(candidate);
              break;
            }
          }
        }
      }
    },
    [syncTabStop],
  );

  return (
    <PlainTreeTabStopContext.Provider value={syncTabStop}>
      <div
        ref={rootRef}
        role="tree"
        aria-label={label}
        aria-multiselectable="true"
        onKeyDown={onKeyDown}
        onFocus={onFocus}
      >
        {children}
      </div>
    </PlainTreeTabStopContext.Provider>
  );
}

/** Non-virtualized tree renderer sharing `FlatTreeRowView` and `TreeDropStore` for small trees. */
export function PlainContextTree({
  env,
  rootId,
  rootPath,
  rootParent = null,
  baseDepth = 0,
  ariaLevelBase = 1,
}: {
  env: TreeEnv;
  rootId: string;
  rootPath: string;
  rootParent?: DropFolder | null;
  baseDepth?: number;
  ariaLevelBase?: number;
}) {
  const { records: copyRecords, notSent: copiesNotSent } = useDriverSnapshot();
  const containerRef = useRef<HTMLDivElement>(null);
  const lastRevealedDoc = useRef<string | null>(null);
  const syncTabStop = useContext(PlainTreeTabStopContext);
  const flattened = useMemo(
    () => flattenTree({ env, rootId, rootPath, rootParent, baseDepth, ariaLevelBase, copyRecords }),
    [env, rootId, rootPath, rootParent, baseDepth, ariaLevelBase, copyRecords],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: row list changes can unmount the active tab stop.
  useLayoutEffect(() => {
    syncTabStop?.();
  }, [flattened.rows, syncTabStop]);
  useEffect(() => () => syncTabStop?.(), [syncTabStop]);
  const over = useTreeDropOver();
  const dropRange =
    over && !over.refused && !over.position ? (flattened.folderRanges.get(over.key) ?? null) : null;

  const activeDocId =
    env.activeDocumentId && flattened.indexByDocumentId.has(env.activeDocumentId)
      ? env.activeDocumentId
      : null;
  useFlattenedSelectionSource(flattened, activeDocId, containerRef);
  useEffect(() => {
    if (!activeDocId) {
      lastRevealedDoc.current = null;
      return;
    }
    if (lastRevealedDoc.current === activeDocId) return;
    lastRevealedDoc.current = activeDocId;
    containerRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeDocId]);

  return (
    <div ref={containerRef}>
      {flattened.rows.map((row, index) => {
        const lit =
          dropRange !== null && index >= dropRange.startIndex && index <= dropRange.endIndex;
        return (
          <div
            key={row.key}
            className={cn(
              lit && role.dropTarget,
              lit && index === dropRange.startIndex && "rounded-t-md",
              lit && index === dropRange.endIndex && "rounded-b-md",
            )}
          >
            <FlatTreeRowView row={row} isTabStop={false} copiesNotSent={copiesNotSent} />
          </div>
        );
      })}
    </div>
  );
}

function TreeDropBackdrop({
  folderRanges,
  virtualizer,
  estimatedSize,
  scrollMargin,
}: {
  folderRanges: ReadonlyMap<string, FolderRange>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  estimatedSize: number;
  scrollMargin: number;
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
  onPinChange?: (entryKey: string, pinned: boolean) => void;
}) {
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
        ) : row.kind === "noteref" ? (
          <NoteReferenceRow
            holderDocId={row.holderDocId}
            holderFolder={row.holderFolder}
            item={row.item}
            depth={row.depth}
          />
        ) : row.kind === "folder-notes" ? (
          <FolderNotesRow
            folderPath={row.folderPath}
            count={row.count}
            isOpen={row.isOpen}
            depth={row.depth}
          />
        ) : row.kind === "stored-note" ? (
          <StoredNoteRow
            file={row.file}
            depth={row.depth}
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
      subscribeState: false,
    },
  );
  const row = useEntryRow(interaction.entry);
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
            env.creation?.placeAt(dir.path);
            env.toggleEntry(dir.entryId);
          }}
          selected={row.selected}
          controlProps={controlProps}
          frameProps={drop.dropProps}
          menu={interaction.menu}
          revealActions
          tone={env.changed?.has(dir.entryId) ? "jade" : undefined}
          tooltip={env.changeTooltip?.(dir.entryId) ?? undefined}
          notice={env.notices.word(dir.entryId) ?? env.folderEnd?.(dir, isOpen)}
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
  onPinChange?: (entryKey: string, pinned: boolean) => void;
}) {
  const env = useTreeEnv();
  const originalsProjectId =
    env.tree.list?.kind === "project" ? env.tree.list.projectId : env.projectId;
  const originals = useProjectOriginals(originalsProjectId);
  const original = originals.get(file.documentId);
  const isNormal = classifyTreeEntry(file.path) === "normal";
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
    onNewNote:
      isNormal && env.notes?.createNoteFor ? () => env.notes?.createNoteFor?.(file) : undefined,
    onOriginalFile: original
      ? () => triggerDocumentOriginalDownload(file.documentId, original.filename)
      : undefined,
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
  const row = useEntryRow(interaction.entry);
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
  const docNotes = isNormal && env.notes ? env.notes.notesFor(file.documentId) : [];
  const notesOpen = docNotes.length > 0 && Boolean(env.notes?.isDocExpanded(file.documentId));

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
        accessory={
          docNotes.length > 0 ? (
            <button
              type="button"
              data-doc-notes-toggle={file.documentId}
              aria-expanded={notesOpen}
              aria-label={
                notesOpen ? t`Hide notes for ${file.name}` : t`Show notes for ${file.name}`
              }
              onClick={(event) => {
                event.stopPropagation();
                env.notes?.toggleDoc(file.documentId);
              }}
              className={cn(
                "focus-ring interactive mr-0.5 inline-flex h-6 shrink-0 cursor-pointer items-center gap-0.5 rounded-md px-1.5 text-[11px] tabular-nums transition-colors",
                notesOpen ? "text-foreground" : "text-muted-foreground/75 hover:text-foreground",
              )}
            >
              <StickyNote className="size-2.5 opacity-75" aria-hidden />
              <span>{docNotes.length}</span>
              {notesOpen ? (
                <ChevronDown className="size-2.5" aria-hidden />
              ) : (
                <ChevronRight className="size-2.5" aria-hidden />
              )}
            </button>
          ) : null
        }
        notice={env.notices.word(file.entryId)}
        tone={env.changed?.has(file.documentId) ? "jade" : undefined}
        tooltip={env.changeTooltip?.(file.documentId) ?? undefined}
      />
    </EntryDestinationPicker>
  );
}

function NoteReferenceRow({
  holderDocId,
  holderFolder,
  item,
  depth,
}: {
  holderDocId: string;
  holderFolder: string;
  item: DocNoteItem;
  depth: number;
}) {
  const env = useTreeEnv();
  const [renaming, setRenaming] = useState(false);
  const canRename = Boolean(item.file && env.capabilities.includes("rename"));

  if (renaming && item.file) {
    return (
      <RenameRow
        options={{
          projectId: env.projectId,
          entryId: item.file.entryId,
          currentName: item.file.name,
          row: item.file,
          kind: "file",
          onDone: () => setRenaming(false),
        }}
        depth={depth}
        icon={StickyNote}
      />
    );
  }

  const actions: RowMenuEntry[] = [
    { id: "open", label: <Trans>Open</Trans>, icon: StickyNote },
    ...(item.file
      ? [{ id: "show-in-folder", label: <Trans>Show in folder</Trans>, icon: FolderOpen }]
      : []),
    ...(canRename ? [{ id: "rename", label: <Trans>Rename</Trans>, icon: Pencil }] : []),
  ];

  const menu: RowMenu = {
    groups: [actions],
    onSelect: (id) => {
      if (id === "open") {
        env.notes?.openNote(item.documentId, {
          fromDocumentId: holderDocId,
          title: item.title,
        });
      } else if (id === "show-in-folder" && item.file) {
        env.notes?.showInFolder(item.file);
      } else if (id === "rename" && canRename) {
        setRenaming(true);
      }
    },
  };

  const folderHint =
    item.folder !== holderFolder ? (item.folder ? item.folder : t`space`) : undefined;

  return (
    <ListRow
      depth={depth}
      dimmed
      icon={StickyNote}
      title={item.title}
      meta={folderHint}
      onOpen={() =>
        env.notes?.openNote(item.documentId, {
          fromDocumentId: holderDocId,
          title: item.title,
        })
      }
      frameProps={{ "data-note-ref-row": `${holderDocId}:${item.documentId}` }}
      menu={menu}
      revealActions
    />
  );
}

function FolderNotesRow({
  folderPath,
  count,
  isOpen,
  depth,
}: {
  folderPath: string;
  count: number;
  isOpen: boolean;
  depth: number;
}) {
  const env = useTreeEnv();
  return (
    <ListRow
      depth={depth}
      dimmed
      icon={isOpen ? ChevronDown : ChevronRight}
      leading={<StickyNote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
      title={t`Notes`}
      meta={count}
      onOpen={() => env.notes?.toggleFolderNotes(folderPath)}
      controlProps={{
        "aria-expanded": isOpen,
      }}
      frameProps={{
        "data-folder-notes-row": folderPath || "__root__",
      }}
    />
  );
}

function StoredNoteRow({
  file,
  depth,
  treeItem,
  onPinChange,
}: {
  file: TreeFile;
  depth: number;
  treeItem: TreeItemAria;
  onPinChange?: (entryKey: string, pinned: boolean) => void;
}) {
  const env = useTreeEnv();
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

  const row = useEntryRow(interaction.entry);
  if (interaction.renaming) {
    return <RenameRow options={interaction.rename} depth={depth} icon={StickyNote} />;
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
      <ListRow
        ref={interaction.controlRef}
        depth={depth}
        dimmed
        icon={StickyNote}
        title={file.name}
        suffix={file.suffix}
        onOpen={() => env.notes?.openNote(file.documentId, { title: file.name })}
        selected={row.selected}
        controlProps={controlProps}
        frameProps={{ "data-stored-note-row": file.documentId }}
        menu={interaction.menu}
        revealActions
        notice={env.notices.word(file.entryId)}
        tone={env.changed?.has(file.documentId) ? "jade" : undefined}
        tooltip={env.changeTooltip?.(file.documentId) ?? undefined}
      />
    </EntryDestinationPicker>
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
