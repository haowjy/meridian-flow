import { createHash } from "node:crypto";
import type { ApplyFilesInput, FileChanges } from "../ports/agent-level-files.js";
import { IMPORT_RECORD_PATH } from "./import/import-record.js";
import { MANIFEST_PATH } from "./mars.js";

type FileInverse = Pick<ApplyFilesInput, "files" | "restoreDeletes" | "keepFolders">;

type PublicationInverse = { folder: string; after: string; before: string | null };

export type FilePackageInverse = FileInverse & {
  publication?: PublicationInverse[];
};

// The tree entry owns both the cascade and its associated publication changes.
export type PackageInverse = FilePackageInverse | { deleteId: string };

export function packageInverse(
  changes: FileChanges,
  saves: readonly { folder: string; saveId?: string; beforePublication?: string | null }[],
): FilePackageInverse | undefined {
  const files = fileInverse(changes);
  const publication = saves.flatMap(({ folder, saveId, beforePublication }) =>
    saveId ? [{ folder, after: saveId, before: beforePublication ?? null }] : [],
  );
  return publication.length ? { ...(files ?? { files: {} }), publication } : files;
}

export type PackageAction<Response> = {
  response: Response;
  inverse?: PackageInverse;
};

export function fileInverse(changes: FileChanges, keepFolders?: true): FileInverse | undefined {
  const files: ApplyFilesInput["files"] = Object.create(null);
  const restoreDeletes: Record<string, string> = Object.create(null);
  for (const [path, { outcome, text, before, documentId, deleteId }] of Object.entries(changes)) {
    if (outcome === "merged") files[path] = { base: text, target: before, documentId };
    if (outcome === "created" && text !== undefined)
      files[path] = {
        deleteDigest: createHash("sha256").update(text).digest("hex"),
        documentId,
        keepWithFolder:
          path.endsWith(`/${MANIFEST_PATH}`) || path.endsWith(`/${IMPORT_RECORD_PATH}`),
      };
    if (deleteId) restoreDeletes[path] = deleteId;
  }
  if (Object.keys(files).length || Object.keys(restoreDeletes).length)
    return { files, restoreDeletes, keepFolders };
}
