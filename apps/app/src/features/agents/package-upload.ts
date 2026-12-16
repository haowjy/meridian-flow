import { t } from "@lingui/core/macro";
import { MAX_IMPORT_UPLOAD_BYTES, SKIPPED_DIRECTORIES } from "@meridian/contracts/agents";
import { zipSync } from "fflate";

const tooLarge = () => new ImportUploadError(t`This package is too large to import.`);
export class ImportUploadError extends Error {}

export function zipUpload(file: File): Blob {
  if (!file.name.toLowerCase().endsWith(".zip"))
    throw new ImportUploadError(t`Choose a folder or a .zip file.`);
  if (file.size > MAX_IMPORT_UPLOAD_BYTES) throw tooLarge();
  return file;
}

async function pack(files: AsyncIterable<{ path: string; file: File }>) {
  const input: Record<string, Uint8Array> = Object.create(null);
  let size = 0;
  let count = 0;
  for await (const { path, file } of files) {
    if (
      path
        .split("/")
        .slice(0, -1)
        .some((part) => SKIPPED_DIRECTORIES.has(part))
    )
      continue;
    size += file.size;
    if (size > MAX_IMPORT_UPLOAD_BYTES) throw tooLarge();
    if (++count > 20_000)
      throw new ImportUploadError(t`This package has too many files to import.`);
    input[path] = new Uint8Array(await file.arrayBuffer());
  }
  if (!count) throw new ImportUploadError(t`This folder has no files.`);
  const zip = zipSync(input, { level: 0, mtime: new Date(2000, 0, 1) });
  if (zip.length > MAX_IMPORT_UPLOAD_BYTES) throw tooLarge();
  return new Blob([new Uint8Array(zip)], { type: "application/zip" });
}

export function pickedFolder(files: readonly File[]) {
  return pack(
    (async function* () {
      for (const file of files)
        yield {
          path: file.webkitRelativePath.split("/").slice(1).join("/"),
          file,
        };
    })(),
  );
}

export function droppedFolder(folder: FileSystemDirectoryEntry) {
  return pack(walk(folder, ""));
}

async function* walk(
  dir: FileSystemDirectoryEntry,
  prefix: string,
): AsyncGenerator<{ path: string; file: File }> {
  const reader = dir.createReader();
  for (;;) {
    const children = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (children.length === 0) return;
    for (const entry of children) {
      const path = `${prefix}${entry.name}`;
      if (entry.isDirectory) {
        if (!SKIPPED_DIRECTORIES.has(entry.name))
          yield* walk(entry as FileSystemDirectoryEntry, `${path}/`);
      } else if (entry.isFile) {
        const file = await new Promise<File>((resolve, reject) =>
          (entry as FileSystemFileEntry).file(resolve, reject),
        );
        yield { path, file };
      }
    }
  }
}
