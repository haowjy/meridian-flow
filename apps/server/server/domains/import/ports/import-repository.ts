import type { AheadMint } from "@meridian/agent-edit/integration";
import type {
  ImportCounts,
  ImportEntryReason,
  ImportEntryState,
  ImportSelection,
  ImportState,
  ImportSummary,
  ImportUnreadableReason,
  WorkId,
} from "@meridian/contracts";
import type { ImportMaintenanceCutoffs } from "../domain/maintenance-policy.js";
import type { ImportPlacement } from "../domain/placement.js";
import type { FileReceipt } from "../domain/receipt.js";
export type ImportRoot = ImportSelection["roots"][number] & { id: string | null; created: boolean };
export interface ImportRecord {
  id: string;
  projectId: string | null;
  workId: WorkId | null;
  userId: string;
  destinationUri: string;
  folderId: string | null;
  roots: ImportRoot[];
  placement: ImportPlacement | null;
  fingerprint: string;
  state: ImportState;
  counts: ImportCounts;
  createdAt: Date;
  lastActivityAt: Date;
  leaseToken: string | null;
  leaseUntil: Date | null;
  claimsWithoutProgress: number;
  fellBack: boolean;
  reason: ImportSummary["reason"];
  revealedAt: Date | null;
  finishedAt: Date | null;
  acknowledgedAt: Date | null;
  objectsSweptAt: Date | null;
  finalSweepAt: Date | null;
}
export interface EntryAhead {
  aheadMints: AheadMint[];
}
export interface ImportEntrySelection {
  rootId: number;
  path: string;
  size: number;
  modifiedAt: number;
  derivedFrom?: string;
  derivedRole?: "asset" | "epub_folder" | "epub_chapter";
  derivedParentId?: string;
  derivedOrder?: number;
  derivedName?: string;
  reasonParams?: { readReason: ImportUnreadableReason };
}
interface ImportEntryBase {
  id: string;
  importId: string;
  ordinal: number;
  selection: ImportEntrySelection;
  state: ImportEntryState;
  reason: ImportEntryReason | null;
  changedAfterUpload: boolean;
  convertedKey: string | null;
}
export type ImportEntry = ImportEntryBase &
  (
    | { kind: "file"; entryId: number; receipt: FileReceipt | null }
    | { kind: "folder"; entryId: null; receipt: null }
    | { kind: "unreadable"; entryId: number; receipt: null }
  );
export type ImportPatch = Partial<
  Omit<ImportRecord, "id" | "projectId" | "workId" | "userId" | "fingerprint" | "createdAt">
>;
export type ImportEntryPatch = Partial<
  Pick<ImportEntry, "state" | "reason" | "changedAfterUpload" | "convertedKey" | "receipt">
>;
export interface ImportRepository {
  organizeTransaction<T>(
    fence: { importId: string; projectId: string; token: string },
    run: (record: ImportRecord) => Promise<T>,
  ): Promise<{ kind: "committed"; value: T } | { kind: "stale_owner" | "project_unavailable" }>;
  transaction<T>(
    run: () => Promise<T>,
    options?: { projectId?: string | null; label: string; userId?: string },
  ): Promise<T>;
  now(): Promise<Date>;
  read(id: string): Promise<ImportRecord | null>;
  lock(id: string): Promise<ImportRecord | null>;
  insert(record: ImportRecord, entries: ImportEntry[]): Promise<boolean>;
  update(id: string, patch: ImportPatch): Promise<void>;
  entries(id: string): Promise<ImportEntry[]>;
  fileEntries(
    importId: string,
    entryIds: number[],
  ): Promise<Extract<ImportEntry, { kind: "file" }>[]>;
  addDerivedEntries(
    importId: string,
    replaceDerived: string[],
    entries: ImportEntry[],
  ): Promise<void>;
  updateEntries(
    importId: string,
    patches: { id: string; patch: ImportEntryPatch }[],
  ): Promise<void>;
  transitionEntries(
    importId: string,
    from: ImportEntryState[],
    patch: Pick<ImportEntryPatch, "state"> & Partial<Pick<ImportEntryPatch, "reason">>,
    ids?: string[],
  ): Promise<void>;
  writeAhead(importId: string, rows: { id: string; ahead: EntryAhead }[]): Promise<void>;
  readAhead(importId: string): Promise<Map<string, EntryAhead>>;
  refreshCounts(id: string): Promise<ImportCounts>;
  hasAwaiting(id: string): Promise<boolean>;
  listOpen(userId: string): Promise<ImportRecord[]>;
  countOpen(userId: string): Promise<number>;
  waiting(record: ImportRecord): Promise<boolean>;
  maintenanceCandidates(limit: number, cutoffs: ImportMaintenanceCutoffs): Promise<ImportRecord[]>;
  deleteEntries(id: string): Promise<void>;
}
