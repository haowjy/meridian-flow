import { useSyncExternalStore } from "react";
import { browserRecord } from "@/client/storage/browser-record";

const listeners = new Set<() => void>();

function record(accountId: string) {
  return browserRecord(
    "local",
    { key: "meridian:library-your-files", version: 1, accountId },
    (value) => (typeof value === "boolean" ? value : undefined),
  );
}

export function useYourFilesOpen(accountId: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => record(accountId).read() ?? false,
    () => false,
  );
}

export function writeYourFilesOpen(accountId: string, open: boolean): void {
  record(accountId).write(open);
  for (const listener of listeners) listener();
}
