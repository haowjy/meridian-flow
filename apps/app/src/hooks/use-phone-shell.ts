import { useSyncExternalStore } from "react";

const SHORT_TOUCH = "(pointer: coarse) and (max-height: 500px)";
const NARROW = "(max-width: 767px)";

export const PHONE_SHELL_QUERY = `(pointer: coarse) and ${NARROW}, ${SHORT_TOUCH}`;

function mediaQuery(query: string) {
  return {
    subscribe(onChange: () => void) {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => {};
      }
      const mql = window.matchMedia(query);
      mql.addEventListener("change", onChange);
      return () => mql.removeEventListener("change", onChange);
    },
    snapshot: () =>
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(query).matches
        : false,
  };
}

const shell = mediaQuery(PHONE_SHELL_QUERY);
const sheet = mediaQuery(`${NARROW}, ${SHORT_TOUCH}`);
const narrow = mediaQuery(NARROW);
const serverSnapshot = () => null;

export function usePhoneShell(): boolean | null {
  return useSyncExternalStore(shell.subscribe, shell.snapshot, serverSnapshot);
}

export function usePhoneSheet(): boolean | null {
  return useSyncExternalStore(sheet.subscribe, sheet.snapshot, serverSnapshot);
}

export function useNarrowViewport(): boolean | null {
  return useSyncExternalStore(narrow.subscribe, narrow.snapshot, serverSnapshot);
}
