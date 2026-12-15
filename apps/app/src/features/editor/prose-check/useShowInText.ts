import { useCallback, useSyncExternalStore } from "react";

const STORAGE_KEY = "flow:prose-check-show-in-text";
const listeners = new Set<() => void>();

function readStored(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") return () => listeners.delete(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function setShowInText(next: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (next) window.localStorage.setItem(STORAGE_KEY, "true");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage quota or private-mode errors
  }
  for (const listener of listeners) listener();
}

/**
 * Device-level display preference for showing inline underlines and gutter scores.
 * Off by default so writers get pure paper until they opt in.
 */
export function useShowInText(): [boolean, (next: boolean) => void] {
  const showInText = useSyncExternalStore(subscribe, readStored, () => false);
  const set = useCallback((next: boolean) => setShowInText(next), []);
  return [showInText, set];
}
