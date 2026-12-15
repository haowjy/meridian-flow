import { ASSETS_ROOT, UNFILED_ROOT } from "./address.js";
import type { WorkId } from "./ids.js";
import type { UploadSignedPut } from "./protocol/upload-intake.js";

export interface ImportSelection {
  importId: string;
  workId?: WorkId;
  destination: { folderUri: string };
  roots: {
    rootId: number;
    kind: "folder" | "file";
    name: string;
    appJson?: string;
    meridianExport?: string;
  }[];
  folders: { rootId: number; path: string }[];
  unreadable?: { rootId: number; path: string; reason?: ImportUnreadableReason }[];
  entries: { entryId: number; rootId: number; path: string; size: number; modifiedAt: number }[];
}
export const IMPORT_AREAS = ["space", "manuscript", "kb", "unfiled", "assets"] as const;
export type ImportArea = (typeof IMPORT_AREAS)[number];

export function importAreaPath(area: ImportArea): string {
  if (area === "space") return "";
  if (area === "unfiled") return UNFILED_ROOT;
  if (area === "assets") return ASSETS_ROOT;
  return area;
}
export type ImportState =
  | "uploading"
  | "organizing"
  | "finishing"
  | "finished"
  | "cancelled"
  | "failed";
export type ImportEntryState =
  | "awaiting"
  | "received"
  | "prepared"
  | "organized"
  | "skipped"
  | "failed";
export type ImportSkipReason =
  | "obsidian_canvas"
  | "trash"
  | "hidden"
  | "unreadable"
  | "export_works"
  | "not_found";
export type ImportEntryReason =
  | ImportSkipReason
  | "too_large"
  | "kept_as_file"
  | "file_unreadable"
  | "changed_after_pick"
  | "upload_lost"
  | "server_error"
  | "tracked_changes_accepted";
export const IMPORT_REASON_NEEDS_LOOK = {
  obsidian_canvas: false,
  trash: false,
  hidden: false,
  export_works: false,
  unreadable: true,
  not_found: true,
  too_large: true,
  kept_as_file: true,
  file_unreadable: true,
  changed_after_pick: true,
  upload_lost: true,
  server_error: true,
  tracked_changes_accepted: true,
} as const satisfies Record<ImportEntryReason, boolean>;
export const IMPORT_NEEDS_LOOK_REASONS = (
  Object.keys(IMPORT_REASON_NEEDS_LOOK) as ImportEntryReason[]
).filter((reason) => IMPORT_REASON_NEEDS_LOOK[reason]);
export function entryNeedsLook(
  entry: Pick<ImportEntryStatus, "state" | "reason" | "changedAfterUpload">,
): boolean {
  return (
    entry.state === "failed" ||
    entry.changedAfterUpload ||
    IMPORT_NEEDS_LOOK_REASONS.some((reason) => reason === entry.reason)
  );
}

export type ImportUnreadableReason =
  | "unreadable"
  | "permission_denied"
  | "not_found"
  | "symlink"
  | "folder_unreadable";
export interface ImportCounts {
  files: number;
  bytes: number;
  received: number;
  receivedBytes: number;
  prepared: number;
  organized: number;
  skipped: number;
  failed: number;
  needsLook: number;
}
export interface ImportSummary {
  importId: string;
  projectId: string;
  state: ImportState;
  label: { kind: "folder" | "files" | "export"; name: string; count: number };
  destination: { folderUri: string; folderId: string | null; fellBack: boolean };
  root: { id: string; name: string; created: boolean } | null;
  counts: ImportCounts;
  waiting: boolean;
  lastActivityAt: string;
  reason: "organize_failed" | "expired" | null;
}
export interface ImportEntryStatus {
  entryId: number;
  rootId: number;
  path: string;
  size: number;
  modifiedAt: number;
  state: ImportEntryState;
  reason: ImportEntryReason | null;
  changedAfterUpload: boolean;
  reasonParams?: { readReason: ImportUnreadableReason };
  documentId: string;
}
export interface ImportDetail extends ImportSummary {
  roots: ImportSelection["roots"];
  entries: ImportEntryStatus[];
}
export interface ImportFilesStartEntry {
  entryId: number;
  sizeBytes: number;
}
export interface ImportFilesStartInput {
  entries: ImportFilesStartEntry[];
}
export type ImportFilesStartSlot =
  | { entryId: number; state: "put"; objectKey: string; put: UploadSignedPut }
  | { entryId: number; state: "oversize" }
  | {
      entryId: number;
      state: "unchanged";
      entryState: ImportEntryState;
      reason: ImportEntryReason | null;
    };
export interface ImportFilesStartResult {
  entries: ImportFilesStartSlot[];
}
export type ImportFilesFinishEntry =
  | {
      kind: "stored";
      entryId: number;
      objectKey: string;
      sizeBytes: number;
      sha256: string;
      changedAfterPick?: boolean;
    }
  | { kind: "oversize"; entryId: number };
export interface ImportFilesFinishInput {
  entries: ImportFilesFinishEntry[];
}
export interface ImportFilesResult {
  entries: Pick<ImportEntryStatus, "entryId" | "state" | "reason">[];
  summary: ImportSummary;
}
export interface ImportSkipsInput {
  entries: { entryId: number; reason: "unreadable" | "not_found" }[];
}
export interface ImportPickedInput {
  entries: { entryId: number; sha256: string; size: number; modifiedAt: number }[];
}
export type ImportRefusalCode =
  | "import_not_found"
  | "entry_not_found"
  | "import_not_uploading"
  | "import_not_failed"
  | "import_not_finished"
  | "import_busy"
  | "import_exists"
  | "import_finished"
  | "too_many_open_imports"
  | "selection_mismatch"
  | "manifest_invalid"
  | "manifest_too_large"
  | "invalid_request"
  | "request_too_large"
  | "too_many_files"
  | "too_many_nodes"
  | "path_too_long"
  | "path_too_deep"
  | "duplicate_root_id"
  | "duplicate_entry_id"
  | "duplicate_selection_path"
  | "invalid_root_path"
  | "invalid_file_root"
  | "unreadable_root_has_entries"
  | "import_too_large"
  | "destination_invalid"
  | "destination_not_found"
  | "invalid_import_file_parts"
  | "duplicate_import_entry_id"
  | "too_many_parts"
  | "storage_failed"
  | "not_uploaded"
  | "size_mismatch"
  | "open_filter_required"
  | "export_marker_root"
  | "export_marker_invalid";
