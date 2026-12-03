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
