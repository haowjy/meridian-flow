import { t } from "@lingui/core/macro";
import type { ChangeEvent, RefObject } from "react";
import { notifyFailure } from "@/components/app/failure-toast";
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

// Resolves null when the writer cancels or the browser refuses the picker; a refusal also shows a toast.
export async function pickDirectory(): Promise<DirectoryHandle | null> {
  try {
    return (
      (await (window as WindowWithDirectoryPicker).showDirectoryPicker?.({ mode: "read" })) ?? null
    );
  } catch (error) {
    if (!(error instanceof DOMException && error.name === "AbortError"))
      notifyFailure({ key: "import-pick", title: t`Couldn't import`, detail: error });
    return null;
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
