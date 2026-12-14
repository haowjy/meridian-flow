import { type Dispatch, type SetStateAction, useCallback, useEffect, useRef } from "react";
import type { TreeView } from "@/core/project-tree/tree-view";
import { parentContextEntryPath } from "./context-entry-name";
import type { EntryRef } from "./entry-drag/entry";
import { type EntrySelection, selectRows } from "./entry-drag/selection";

export type TreeReveal = { folderId: string; openSidebar?: boolean; inFiles?: boolean };
type Listener = (event: TreeReveal) => void;

const FRESH_MS = 2000;

const listeners = new Set<Listener>();
let latest: { event: TreeReveal; at: number } | null = null;

function reveal(event: TreeReveal) {
  latest = { event, at: Date.now() };
  for (const listener of listeners) listener(event);
}

export function revealPlaced(
  folderId: string,
  rows: readonly EntryRef[],
  selection: EntrySelection | null,
) {
  reveal({ folderId });
  selectRows(selection, rows);
}

export function subscribeTreeReveal(listener: Listener) {
  listeners.add(listener);
  if (latest && Date.now() - latest.at < FRESH_MS) listener(latest.event);
  return () => {
    listeners.delete(listener);
  };
}

export function revealFolderInSidebar(folderId: string, options?: { inFiles?: boolean }) {
  reveal({ folderId, openSidebar: true, inFiles: options?.inFiles });
}

export function expandTreePath(
  tree: TreeView,
  path: string,
  setExpandedEntryIds: Dispatch<SetStateAction<Record<string, boolean>>>,
  ancestorIds?: readonly string[],
) {
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0 && !ancestorIds?.length) return;
  setExpandedEntryIds((current) => {
    const next = { ...current };
    for (const id of ancestorIds ?? []) next[id] = true;
    for (let at = 1; at < segments.length; at += 1) {
      const folder = tree.findFolder(segments.slice(0, at).join("/"));
      if (folder) next[folder.entryId] = true;
    }
    const entry = segments.length > 0 ? tree.findPath(path) : null;
    if (entry?.kind === "dir") next[entry.entryId] = true;
    return next;
  });
}

export function useTreeReveal({
  tree,
  activeDocumentId,
  setExpandedEntryIds,
  ancestorIds,
  onActiveRevealed,
  onFolderRevealed,
}: {
  tree: TreeView | null;
  activeDocumentId: string | null;
  setExpandedEntryIds: Dispatch<SetStateAction<Record<string, boolean>>>;
  ancestorIds?: readonly string[];
  onActiveRevealed?: () => void;
  onFolderRevealed?: (event: TreeReveal) => void;
}) {
  const revealPath = useCallback(
    (path: string) => {
      if (!tree) return;
      expandTreePath(tree, path, setExpandedEntryIds, ancestorIds);
    },
    [tree, setExpandedEntryIds, ancestorIds],
  );

  const onRevealRef = useRef<(event: TreeReveal) => void>(() => undefined);
  onRevealRef.current = (event) => {
    const entry = tree?.entry(event.folderId);
    if (entry?.kind !== "dir") return;
    revealPath(entry.path);
    onFolderRevealed?.(event);
  };
  useEffect(() => subscribeTreeReveal((event) => onRevealRef.current(event)), []);

  const activeLocationPath =
    (activeDocumentId && tree?.findDocument(activeDocumentId)?.path) || null;
  const revealed = useRef<string | null>(null);
  const onActiveRef = useRef(onActiveRevealed);
  onActiveRef.current = onActiveRevealed;
  useEffect(() => {
    if (!activeLocationPath) {
      revealed.current = null;
      return;
    }
    if (revealed.current === activeLocationPath) return;
    revealed.current = activeLocationPath;
    onActiveRef.current?.();
    revealPath(parentContextEntryPath(activeLocationPath));
  }, [activeLocationPath, revealPath]);

  const openFolder = useCallback(
    (folderId: string) => {
      const entry = tree?.entry(folderId);
      if (entry?.kind !== "dir") return;
      revealPath(entry.path);
    },
    [tree, revealPath],
  );

  return { revealPath, openFolder, activeLocationPath };
}
