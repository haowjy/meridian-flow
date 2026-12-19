import { createHash } from "node:crypto";
import { IMPORT_ADMISSION, type ImportFilesFinishEntry } from "@meridian/contracts";
import type { Filetype } from "@meridian/contracts/protocol";
import type { ImageDimensions } from "@meridian/contracts/threads";
import { frontmatterAliases, splitFrontmatter } from "@meridian/markup/frontmatter";
import { type ImagePreviewFailureReason, ingestStoredObject } from "../../file-intake/index.js";
import type { ObjectStorePort } from "../../storage/index.js";
import type {
  ImportEntry,
  ImportEntryPatch,
  ImportRecord,
  ImportRepository,
} from "../ports/import-repository.js";
import { importFacts } from "./classify.js";
import { IMPORT_LIMITS, ImportError } from "./manifest.js";
import { stagingKey, stagingKeyTime } from "./staging-key.js";

export interface FileReceipt {
  objectKey: string;
  storageUrl: string;
  receivedSize: number;
  sha256: string;
  hasPreview: boolean;
  imageDimensions?: ImageDimensions | null;
  previewDimensions?: ImageDimensions | null;
  facts: {
    kind: "note" | "code" | "docx" | "epub" | "binary";
    filetype: Filetype;
    mimeType: string;
    name: string;
    extension: string;
  };
  aliases: string[];
}

export type ImportPart = ImportFilesFinishEntry;

export type ReceiptCandidate =
  | {
      kind: "receipt";
      entryId: number;
      receipt: FileReceipt;
      changedAfterPick: boolean;
      keptAsFile: boolean;
      unreadable: boolean;
    }
  | { kind: "oversize"; entryId: number }
  | { kind: "unchanged"; entryId: number };

export async function prepareReceipts(
  repo: ImportRepository,
  objects: ObjectStorePort,
  previewFailed: (reason: ImagePreviewFailureReason) => void,
  record: ImportRecord,
  parts: ImportPart[],
  signal: AbortSignal,
): Promise<ReceiptCandidate[]> {
  signal.throwIfAborted();
  if (parts.length > IMPORT_ADMISSION.partsPerRequest)
    throw new ImportError(413, "too_many_parts", { limit: IMPORT_ADMISSION.partsPerRequest });
  if (new Set(parts.map((part) => part.entryId)).size !== parts.length)
    throw new ImportError(400, "duplicate_import_entry_id");
  const entries = new Map(
    (
      await repo.fileEntries(
        record.id,
        parts.map((part) => part.entryId),
      )
    ).map((entry) => [entry.entryId, entry]),
  );
  for (const part of parts)
    if (!entries.has(part.entryId)) throw new ImportError(404, "entry_not_found");
  const candidates: ReceiptCandidate[] = [];
  for (const part of parts) {
    signal.throwIfAborted();
    const entry = entries.get(part.entryId)!;
    if (entry.receipt) {
      candidates.push({ kind: "unchanged", entryId: part.entryId });
      continue;
    }
    if (record.state !== "uploading") throw new ImportError(409, "import_not_uploading");
    if (entry.state !== "awaiting") {
      candidates.push({ kind: "unchanged", entryId: part.entryId });
      continue;
    }
    if (part.kind === "oversize" || part.sizeBytes > IMPORT_ADMISSION.fileBytes) {
      candidates.push({ kind: "oversize", entryId: part.entryId });
      continue;
    }
    const incomingPrefix = `incoming/imports/${record.id}/${part.entryId}/`;
    if (
      !part.objectKey.startsWith(incomingPrefix) ||
      !Number.isFinite(stagingKeyTime(part.objectKey))
    ) {
      throw new ImportError(400, "invalid_import_file_parts");
    }
    const finalKey = stagingKey(record.id, part.entryId);
    const root = record.roots.find((root) => root.rootId === entry.selection.rootId);
    const filename = entry.selection.path.split("/").at(-1) || root?.name || "";

    const ingested = await ingestStoredObject({
      objectStore: objects,
      incomingKey: part.objectKey,
      finalKey,
      filename,
      sizeBytes: part.sizeBytes,
      recognizeDocx: true,
      recognizeEpub: true,
      onPreviewFailure: previewFailed,
    });
    if (!ingested.ok) {
      if (ingested.error === "not_found") throw new ImportError(409, "not_uploaded");
      if (ingested.error === "size_mismatch") {
        void objects.delete(part.objectKey).catch(() => {});
        throw new ImportError(400, "size_mismatch");
      }
      void objects.delete(finalKey).catch(() => {});
      throw new ImportError(502, "storage_failed");
    }
    void objects.delete(part.objectKey).catch(() => {});

    const result = ingested.value;
    const { keptAsFile, facts } = importFacts(filename, {
      docx: result.kind === "docx",
      epub: result.kind === "epub",
      kind: result.kind === "code" ? "text" : result.kind === "note" ? "prose" : "stored",
      name: result.name,
      extension: result.extension,
      filetype: result.fileType,
      mimeType: result.mimeType,
      keptAsFile: result.keptAsFile,
    });
    const sha256 = result.textBytes
      ? createHash("sha256").update(result.textBytes).digest("hex")
      : part.sha256;
    const aliases =
      facts.kind === "note" && result.text !== null
        ? frontmatterAliases(splitFrontmatter(result.text).frontmatter?.text ?? "")
        : [];

    candidates.push({
      kind: "receipt",
      entryId: part.entryId,
      changedAfterPick: part.changedAfterPick ?? false,
      keptAsFile,
      unreadable: result.unreadable,
      receipt: {
        objectKey: finalKey,
        storageUrl: result.storageUrl,
        receivedSize: result.sizeBytes,
        sha256,
        hasPreview: result.hasPreview,
        ...(result.imageDimensions ? { imageDimensions: result.imageDimensions } : {}),
        ...(result.hasPreview && result.previewDimensions
          ? { previewDimensions: result.previewDimensions }
          : {}),
        facts,
        aliases,
      },
    });
  }
  return candidates;
}

export function receiptPatches(
  candidates: ReceiptCandidate[],
  entries: ImportEntry[],
  now: Date,
  receivedBytes: number,
): { id: string; patch: ImportEntryPatch }[] {
  const live = new Map(entries.map((entry) => [entry.entryId, entry]));
  const patches: { id: string; patch: ImportEntryPatch }[] = [];
  for (const candidate of candidates) {
    const entry = live.get(candidate.entryId);
    if (entry?.state !== "awaiting" || candidate.kind === "unchanged") continue;
    if (
      candidate.kind === "oversize" ||
      receivedBytes + candidate.receipt.receivedSize > IMPORT_ADMISSION.totalBytes
    ) {
      patches.push({ id: entry.id, patch: { state: "failed", reason: "too_large" } });
    } else if (
      now.getTime() - stagingKeyTime(candidate.receipt.objectKey) <
      IMPORT_LIMITS.receiptAgeMs
    ) {
      receivedBytes += candidate.receipt.receivedSize;
      patches.push({
        id: entry.id,
        patch: {
          state: "received",
          reason: candidate.changedAfterPick
            ? "changed_after_pick"
            : candidate.unreadable
              ? "file_unreadable"
              : candidate.keptAsFile
                ? "kept_as_file"
                : null,
          receipt: candidate.receipt,
        },
      });
    }
  }
  return patches;
}
