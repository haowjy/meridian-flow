import type { ApplyFilesInput, FileChanges } from "../ports/agent-level-files.js";
import { MANIFEST_PATH } from "./mars.js";

type FileInverse = Pick<ApplyFilesInput, "files" | "restoreDeletes" | "keepFolders">;

export type PackageInverse = FileInverse & {
  publication?: { folder: string; after: string; before: string | null };
};

export type PackageAction<Response> = { response: Response; inverse?: PackageInverse };

export function fileInverse(changes: FileChanges, keepFolders?: true): FileInverse | undefined {
  const files: ApplyFilesInput["files"] = Object.create(null);
  const restoreDeletes: Record<string, string> = Object.create(null);
  for (const [path, { outcome, text, before, documentId, deleteId }] of Object.entries(changes)) {
    if (outcome === "merged") files[path] = { base: text, target: before, documentId };
    if (outcome === "created")
      files[path] = { base: text, documentId, keepWithFolder: path.endsWith(`/${MANIFEST_PATH}`) };
    if (deleteId) restoreDeletes[path] = deleteId;
  }
  if (Object.keys(files).length || Object.keys(restoreDeletes).length)
    return { files, restoreDeletes, keepFolders };
}
