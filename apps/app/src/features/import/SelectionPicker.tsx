import type { ChangeEvent, RefObject } from "react";
import type { DirectoryHandle } from "./read-picked";

type WindowWithDirectoryPicker = Window & {
  showDirectoryPicker?: (options?: { mode?: "read" | "readwrite" }) => Promise<DirectoryHandle>;
};

export function hasDirectoryPicker(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof (window as WindowWithDirectoryPicker).showDirectoryPicker === "function"
  );
}

// Feature-detect showDirectoryPicker or webkitdirectory, excluding iOS where webkitdirectory reports support yet cannot pick a folder.
export function canPickFolders(): boolean {
  if (hasDirectoryPicker()) return true;
  if (typeof document === "undefined") return false;
  const input = document.createElement("input");
  if (!("webkitdirectory" in input)) return false;
  const ios =
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  return !ios;
}

export async function pickDirectory(): Promise<DirectoryHandle | null> {
  const picker = (window as WindowWithDirectoryPicker).showDirectoryPicker;
  if (typeof picker !== "function") return null;
  try {
    return await picker.call(window, { mode: "read" });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") return null;
    throw error;
  }
}

export function PickInputs({
  folderRef,
  filesRef,
  onPick,
}: {
  folderRef: RefObject<HTMLInputElement | null>;
  filesRef: RefObject<HTMLInputElement | null>;
  onPick: (files: File[]) => void;
}) {
  const handle = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length) onPick(files);
  };
  return (
    <>
      <input
        ref={folderRef}
        type="file"
        hidden
        data-import-input="folder"
        {...{ webkitdirectory: "" }}
        onChange={handle}
      />
      <input
        ref={filesRef}
        type="file"
        multiple
        hidden
        data-import-input="files"
        onChange={handle}
      />
    </>
  );
}
