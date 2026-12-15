import { importPathDisposition } from "@meridian/contracts";
import type { DroppedItems } from "@/lib/dropped-items";
import { isImportableName, normalizeName } from "./path-rules";
import { type SelectedRoot, type Selection, unreadableReason } from "./selection";
import {
  type DirectoryChild,
  type DirectoryReadOptions,
  type DirectorySource,
  readDirectorySource,
  type Seen,
  spent,
} from "./walk-directory";

export async function readDropped(
  items: DroppedItems,
  options: DirectoryReadOptions = {},
): Promise<Selection> {
  const selection: Selection = { roots: [], leftOut: [] };
  const seen: Seen = { count: 0, unreadable: 0 };
  const report = options.onProgress ?? (() => {});
  const entries = items.entries.filter((entry) => entry !== null);
  const sources: (FileSystemEntry | File)[] = entries.length > 0 ? entries : items.files;
  for (const source of sources) {
    if (options.signal?.aborted || spent(seen)) break;
    const name = source.name;
    const kind = source instanceof File || source.isFile ? "file" : "folder";
    if (
      importPathDisposition(name) === "omit" ||
      (kind === "folder" && (name === ".git" || name === ".obsidian"))
    )
      continue;
    if (!isImportableName(name)) {
      selection.leftOut.push({ name, kind });
      continue;
    }
    if (kind === "file") {
      const root: SelectedRoot = {
        rootId: selection.roots.length,
        kind: "file",
        name: normalizeName(name),
        files: [],
        folders: [],
        unreadable: [],
      };
      try {
        const file =
          source instanceof File ? source : await entryFile(source as FileSystemFileEntry);
        root.files.push({ path: "", file });
        seen.count += 1;
        report(seen.count, name);
      } catch (error) {
        root.unreadable.push({ path: "", reason: unreadableReason(error) });
        seen.unreadable += 1;
      }
      selection.roots.push(root);
      continue;
    }
    try {
      const root = await readDirectorySource(
        entryDirectorySource(source as FileSystemDirectoryEntry),
        selection.roots.length,
        seen,
        { signal: options.signal, onProgress: report },
      );
      selection.roots.push(root);
    } catch {
      selection.leftOut.push({ name, kind: "folder" });
    }
  }
  selection.roots.forEach((root, index) => {
    root.rootId = index;
  });
  return selection;
}

function entryDirectorySource(directory: FileSystemDirectoryEntry): DirectorySource {
  return {
    name: directory.name,
    async list(): Promise<DirectoryChild[]> {
      const children = await listDirectory(directory);
      return children.map((child) =>
        child.isDirectory
          ? {
              kind: "folder",
              name: child.name,
              directory: entryDirectorySource(child as FileSystemDirectoryEntry),
            }
          : {
              kind: "file",
              name: child.name,
              open: () => entryFile(child as FileSystemFileEntry),
            },
      );
    },
    childFile: (name) => childFile(directory, name),
    childDirectory: async (name) => {
      const child = await childDirectory(directory, name);
      return child ? entryDirectorySource(child) : null;
    },
  };
}

async function listDirectory(directory: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = directory.createReader();
  const all: FileSystemEntry[] = [];
  while (true) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function childFile(directory: FileSystemDirectoryEntry, name: string): Promise<File | null> {
  return new Promise((resolve) =>
    directory.getFile(
      name,
      { create: false },
      (entry) => entryFile(entry as FileSystemFileEntry).then(resolve, () => resolve(null)),
      () => resolve(null),
    ),
  );
}

function childDirectory(
  directory: FileSystemDirectoryEntry,
  name: string,
): Promise<FileSystemDirectoryEntry | null> {
  return new Promise((resolve) =>
    directory.getDirectory(
      name,
      { create: false },
      (entry) => resolve(entry as FileSystemDirectoryEntry),
      () => resolve(null),
    ),
  );
}
