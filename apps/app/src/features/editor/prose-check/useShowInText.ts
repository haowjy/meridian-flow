import { useSyncExternalStore } from "react";
import { browserStorage } from "@/client/storage/browser-record";
import { createPreferenceSubscribers } from "@/lib/preference-subscribers";

const STORAGE_KEY = "flow:prose-check-show-in-text";
const subscribers = createPreferenceSubscribers(STORAGE_KEY, () => {});

function readStored(): boolean {
  try {
    return browserStorage("local")?.getItem(STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function setShowInText(next: boolean): void {
  try {
    const storage = browserStorage("local");
    if (next) storage?.setItem(STORAGE_KEY, "true");
    else storage?.removeItem(STORAGE_KEY);
  } catch {
    // Private mode or quota: the toggle still applies to this tab.
  }
  subscribers.notify();
}

/**
 * Device-level display preference for inline underlines and gutter scores,
 * shared across tabs. Off by default so writers get pure paper until they opt in.
 */
export function useShowInText(): [boolean, (next: boolean) => void] {
  return [useSyncExternalStore(subscribers.subscribe, readStored, () => false), setShowInText];
}
