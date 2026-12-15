import { ASSETS_ROOT } from "../address.js";
import type { ContextEntryValidationReason } from "../context-entry-validation.js";
import type { Filetype } from "./filetype.js";

export type UploadOwner =
  | { kind: "chat"; projectId: string; chatId: string }
  | { kind: "source"; projectId: string };

export const MAX_UPLOAD_BYTES = 100_000_000;

export const ASSETS_FOLDER = ASSETS_ROOT;

/** Active upload senders heartbeat at this cadence; the server treats an open intake untouched past `UPLOAD_STALE_MS` as expired. */
export const UPLOAD_HEARTBEAT_MS = 10_000;
export const UPLOAD_STALE_MS = 25_000;

export interface StartUploadInput {
  intakeId: string;
  filename: string;
  sizeBytes: number;
  mimeType: string;
}

export interface UploadSignedPut {
  url: string;
  headers: Record<string, string>;
}

export type UploadStart = { name: string } & (
  | { state: "reserved"; documentId: string; put: UploadSignedPut }
  | { state: "stored"; documentId: string }
  | { state: "finalized"; result: UploadIntakeResult }
);

export interface UploadIntakeResult {
  documentId: string;
  uri: string;
  fileType: Filetype;
}

export type UploadIntakeError =
  | { code: "owner_unavailable" | "idempotency_conflict" | "storage_failed" }
  | { code: "too_large"; limitBytes: number }
  | { code: "size_mismatch" }
  | { code: "not_uploaded" }
  | { code: "invalid_filename"; reason: ContextEntryValidationReason };

export type UploadIntakeStatus =
  | { state: "uploading" }
  | { state: "finalized"; documentId: string }
  | { state: "expired" }
  | { state: "missing" };

export type ChatUploadsResult = {
  uploads: readonly {
    documentId: string;
    name: string;
    fileType: Filetype;
    uri: string;
    editable: boolean;
    attachedAt: string;
    chatRef: string | null;
  }[];
};
