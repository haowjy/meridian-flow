import { t } from "@lingui/core/macro";
import {
  IMPORT_REASON_NEEDS_LOOK,
  type ImportEntryReason,
  type ImportEntryStatus,
} from "@meridian/contracts";
import { UploadStorageError } from "@/client/api/direct-upload";
import { ImportRequestError } from "@/client/api/imports-api";
import { uploadErrorForCode, uploadErrorMessage } from "@/client/api/upload-request";

function failureSentence(reason: ImportEntryReason | null | undefined): string {
  switch (reason) {
    case "too_large":
      return t`Too large`;
    case "kept_as_file":
      return t`Kept as a file`;
    case "tracked_changes_accepted":
      return t`Tracked changes accepted`;
    case "file_unreadable":
      return t`Couldn't read this file. Kept as uploaded.`;
    case "changed_after_pick":
      return t`Changed`;
    case "upload_lost":
      return t`Upload lost`;
    case "not_found":
      return t`Not found`;
    case "unreadable":
      return t`Couldn't read`;
    case "obsidian_canvas":
      return t`Not imported`;
    case "hidden":
      return t`Hidden file.`;
    case "trash":
      return t`In the trash folder.`;
    case "export_works":
      return t`Not imported`;
    default:
      return t`Couldn't import`;
  }
}
export function problemSentences(
  entry: Pick<ImportEntryStatus, "state" | "reason" | "changedAfterUpload">,
): string[] {
  const sentences: string[] = [];
  if (entry.state === "failed" || (entry.reason && IMPORT_REASON_NEEDS_LOOK[entry.reason]))
    sentences.push(failureSentence(entry.reason));
  if (entry.changedAfterUpload) sentences.push(t`Edited after upload`);
  return sentences;
}
export function refusalReason(error: unknown): string | undefined {
  if (!(error instanceof ImportRequestError)) return undefined;
  const uploadError = error.code ? uploadErrorForCode(error.code) : null;
  if (uploadError) return uploadError.message;
  switch (error.code) {
    case "too_many_files":
    case "too_many_nodes":
      return t`Too many files`;
    case "import_too_large":
    case "manifest_too_large":
    case "request_too_large":
      return t`Too large`;
    case "too_many_open_imports":
      return t`Too many imports`;
    case "path_too_long":
    case "path_too_deep":
      return t`Path too long`;
    case "destination_not_found":
    case "destination_invalid":
      return t`Folder not found`;
    case "export_marker_invalid":
    case "export_marker_root":
      return t`Can't read export`;
    default:
      return undefined;
  }
}

export function refusalSentence(error: unknown): string {
  return refusalReason(error) ?? t`Couldn't import`;
}

export function isOfflineUploadError(error: unknown): boolean {
  if (error instanceof ImportRequestError && error.status === 0) return true;
  return (
    error instanceof UploadStorageError &&
    typeof navigator !== "undefined" &&
    navigator.onLine === false
  );
}

export function uploadFailureMessage(error: unknown): string {
  return uploadErrorMessage(error, refusalSentence(error));
}
