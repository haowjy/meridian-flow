import {
  COMMENT_FOLDER,
  EXPORT_MARKER_FILENAME,
  importPathDisposition,
  normalizeNamePath,
} from "@meridian/contracts";
import { isImportableName, isImportablePath, normalizeName } from "./path-rules";
import { readSideFile, type SelectedRoot, type Selection } from "./selection";
import {
  type DirectoryChild,
  type DirectoryReadOptions,
  type DirectorySource,
  readDirectorySource,
} from "./walk-directory";

const APP_JSON = ".obsidian/app.json";

export type FileHandle = {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<File>;
};

export type DirectoryHandle = {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterable<FileHandle | DirectoryHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  getDirectoryHandle(name: string): Promise<DirectoryHandle>;
};

export async function hasExportMarker(handle: DirectoryHandle): Promise<boolean> {
  try {
    await handle.getFileHandle(EXPORT_MARKER_FILENAME);
    return true;
  } catch {
    return false;
  }
}

export async function readDirectoryHandle(
  handle: DirectoryHandle,
  options: DirectoryReadOptions = {},
): Promise<Selection> {
  const name = handle.name;
  if (importPathDisposition(name) === "omit" || name === ".git" || name === ".obsidian")
    return { roots: [], leftOut: [] };
  if (!isImportableName(name)) return { roots: [], leftOut: [{ name, kind: "folder" }] };
  try {
    const root = await readDirectorySource(
      handleDirectorySource(handle),
      0,
      { count: 0, unreadable: 0 },
      options,
    );
    return { roots: [root], leftOut: [] };
  } catch {
    return { roots: [], leftOut: [{ name, kind: "folder" }] };
  }
}

function handleDirectorySource(handle: DirectoryHandle): DirectorySource {
  return {
    name: handle.name,
    async list(): Promise<DirectoryChild[]> {
      const all: DirectoryChild[] = [];
      for await (const entry of handle.values()) {
        if (entry.kind === "directory")
          all.push({
            kind: "folder",
            name: entry.name,
            directory: handleDirectorySource(entry),
          });
        else
          all.push({
            kind: "file",
            name: entry.name,
            open: () => entry.getFile(),
          });
      }
      return all;
    },
    async childFile(name: string): Promise<File | null> {
      try {
        const file = await handle.getFileHandle(name);
        return await file.getFile();
      } catch {
        return null;
      }
    },
    async childDirectory(name: string): Promise<DirectorySource | null> {
      try {
        const directory = await handle.getDirectoryHandle(name);
        return handleDirectorySource(directory);
      } catch {
        return null;
      }
    },
  };
}

export function pickedFolderInfo(files: readonly File[]): {
  isFolder: boolean;
  rootName: string | undefined;
  isExport: boolean;
  hasComments: boolean;
} {
  const isFolder = files.length > 0 && files.every((file) => file.webkitRelativePath.includes("/"));
  if (!isFolder)
    return { isFolder: false, rootName: undefined, isExport: false, hasComments: false };
  const rootName = files[0].webkitRelativePath.split("/")[0];
  let isExport = false;
  let hasComments = false;
  for (const file of files) {
    const segments = file.webkitRelativePath.split("/");
    if (segments.length === 2 && file.name === EXPORT_MARKER_FILENAME) isExport = true;
    if (segments.slice(1).includes(COMMENT_FOLDER)) hasComments = true;
    if (isExport && hasComments) break;
  }
  return { isFolder, rootName, isExport, hasComments };
}

export async function readPicked(files: readonly File[]): Promise<Selection> {
  const folderPick =
    files.length > 0 && files.every((file) => file.webkitRelativePath.includes("/"));
  return folderPick ? readFolderPick(files) : readLooseFiles(files);
}

async function readFolderPick(files: readonly File[]): Promise<Selection> {
  const name = files[0].webkitRelativePath.split("/")[0];
  if (!isImportableName(name)) return { roots: [], leftOut: [{ name, kind: "folder" }] };
  const root: SelectedRoot = {
    rootId: 0,
    kind: "folder",
    name: normalizeName(name),
    files: [],
    folders: [],
    unreadable: [],
  };
  for (const file of files) {
    const path = file.webkitRelativePath.slice(name.length + 1);
    if (path === APP_JSON) root.appJson = await readSideFile(file);
    else if (path === EXPORT_MARKER_FILENAME) root.meridianExport = await readSideFile(file);
    if (importPathDisposition(path) === "omit") continue;
    if (!isImportablePath(path))
      root.unreadable.push({ path: normalizeNamePath(path), reason: "unreadable" });
    else root.files.push({ path: normalizeNamePath(path), file });
  }
  return { roots: [root], leftOut: [] };
}

async function readLooseFiles(files: readonly File[]): Promise<Selection> {
  const selection: Selection = { roots: [], leftOut: [] };
  for (const file of files) {
    if (importPathDisposition(file.name) === "omit") continue;
    if (!isImportableName(file.name)) {
      selection.leftOut.push({ name: file.name, kind: "file" });
      continue;
    }
    selection.roots.push({
      rootId: selection.roots.length,
      kind: "file",
      name: normalizeName(file.name),
      files: [{ path: "", file }],
      folders: [],
      unreadable: [],
    });
  }
  return selection;
}
