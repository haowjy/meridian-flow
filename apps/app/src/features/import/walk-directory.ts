import {
  EXPORT_MARKER_FILENAME,
  importPathDisposition,
  normalizeNamePath,
  overFileBudget,
} from "@meridian/contracts";
import { isImportableName, normalizeName } from "./path-rules";
import { readSideFile, type SelectedRoot, unreadableReason } from "./selection";

export type DirectoryChild =
  | { kind: "file"; name: string; open(): Promise<File> }
  | { kind: "folder"; name: string; directory: DirectorySource };

export type DirectorySource = {
  name: string;
  list(): Promise<DirectoryChild[]>;
  childFile(name: string): Promise<File | null>;
  childDirectory(name: string): Promise<DirectorySource | null>;
};

export type DirectoryReadOptions = {
  signal?: AbortSignal;
  onProgress?: (count: number, name: string) => void;
};

export type Seen = { count: number; unreadable: number };

type Walk = {
  root: SelectedRoot;
  seen: Seen;
  report: (count: number, name: string) => void;
  signal?: AbortSignal;
};

const FILE_BATCH = 24;

export const spent = (seen: Seen) => overFileBudget(seen.count, seen.unreadable);

export async function readDirectorySource(
  directory: DirectorySource,
  rootId: number,
  seen: Seen,
  options: DirectoryReadOptions = {},
): Promise<SelectedRoot> {
  const root: SelectedRoot = {
    rootId,
    kind: "folder",
    name: normalizeName(directory.name),
    files: [],
    folders: [],
    unreadable: [],
  };
  const walk: Walk = {
    root,
    seen,
    report: options.onProgress ?? (() => {}),
    signal: options.signal,
  };
  await readSettings(directory, root);
  await walkDirectory(directory, "", walk);
  return root;
}

async function readSettings(directory: DirectorySource, root: SelectedRoot) {
  const marker = await directory.childFile(EXPORT_MARKER_FILENAME);
  if (marker) root.meridianExport = await readSideFile(marker);
  const settings = await directory.childDirectory(".obsidian");
  const appJson = settings ? await settings.childFile("app.json") : null;
  if (appJson) root.appJson = await readSideFile(appJson);
}

async function walkDirectory(directory: DirectorySource, path: string, walk: Walk) {
  const children = await directory.list();
  const subdirectories: Extract<DirectoryChild, { kind: "folder" }>[] = [];
  const files: Extract<DirectoryChild, { kind: "file" }>[] = [];
  for (const child of children) {
    const childPath = path ? `${path}/${child.name}` : child.name;
    if (importPathDisposition(childPath) === "omit" || child.name === ".git") continue;
    if (!isImportableName(child.name)) {
      walk.root.unreadable.push({
        path: normalizeNamePath(childPath),
        reason: child.kind === "folder" ? "folder_unreadable" : "unreadable",
      });
      walk.seen.unreadable += 1;
      continue;
    }
    if (child.kind === "folder") subdirectories.push(child);
    else files.push(child);
  }
  for (let start = 0; start < files.length; start += FILE_BATCH) {
    if (walk.signal?.aborted || spent(walk.seen)) return;
    const batch = files.slice(start, start + FILE_BATCH);
    const opened = await Promise.allSettled(batch.map((child) => child.open()));
    opened.forEach((result, index) => {
      const entryPath = normalizeNamePath(
        path ? `${path}/${batch[index].name}` : batch[index].name,
      );
      if (result.status === "fulfilled") {
        walk.root.files.push({ path: entryPath, file: result.value });
        walk.seen.count += 1;
      } else {
        walk.root.unreadable.push({ path: entryPath, reason: unreadableReason(result.reason) });
        walk.seen.unreadable += 1;
      }
    });
    walk.report(walk.seen.count, walk.root.name);
  }
  for (const child of subdirectories) {
    if (walk.signal?.aborted || spent(walk.seen)) return;
    const childPath = normalizeNamePath(path ? `${path}/${child.name}` : child.name);
    try {
      walk.root.folders.push(childPath);
      await walkDirectory(child.directory, path ? `${path}/${child.name}` : child.name, walk);
    } catch {
      const prefix = `${childPath}/`;
      walk.root.folders = walk.root.folders.filter(
        (folder) => folder !== childPath && !folder.startsWith(prefix),
      );
      const kept = walk.root.files.filter((file) => !file.path.startsWith(prefix));
      walk.seen.count -= walk.root.files.length - kept.length;
      walk.root.files = kept;
      walk.root.unreadable.push({ path: childPath, reason: "folder_unreadable" });
      walk.seen.unreadable += 1;
    }
  }
}
