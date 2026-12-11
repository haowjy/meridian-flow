import { createHash } from "node:crypto";
import { IMPORT_ADMISSION, type ImportFilesFinishEntry } from "@meridian/contracts";
import { classifyFiletype, type Filetype, splitExtension } from "@meridian/contracts/protocol";
import type { ImageDimensions } from "@meridian/contracts/threads";
import { frontmatterAliases, splitFrontmatter } from "@meridian/markup/frontmatter";
import {
  classifyUpload,
  type ImagePreviewFailureReason,
  inspectImageHead,
  PREVIEW_SOURCE_MAX_BYTES,
  saveImagePreview,
  TRACKED_TEXT_PERFORMANCE_FENCE_BYTES,
} from "../../file-intake/index.js";
import { createObjectStorageUrl, type ObjectStorePort } from "../../storage/index.js";
import type {
  ImportEntry,
  ImportEntryPatch,
  ImportRecord,
  ImportRepository,
} from "../ports/import-repository.js";
import { classify } from "./classify.js";
import { IMPORT_LIMITS, ImportError } from "./manifest.js";
import { stagingKey, stagingKeyTime } from "./staging-key.js";

// Enough of an image's start to read its dimensions past EXIF; file type is judged from CLASSIFY_BYTES.
const HEAD_BYTES = 64 * 1024;
const CLASSIFY_BYTES = 8 * 1024;

export interface FileReceipt {
  objectKey: string;
  storageUrl: string;
  receivedSize: number;
  sha256: string;
  hasPreview: boolean;
  imageDimensions?: ImageDimensions | null;
  previewDimensions?: ImageDimensions | null;
  facts: {
    kind: "note" | "code" | "docx" | "binary";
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
    }
  | { kind: "oversize"; entryId: number }
  | { kind: "unchanged"; entryId: number };

const PREVIEWS_IN_FLIGHT = 2;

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
  const queued = new Set<Promise<void>>();
  const queuePreview = async (task: () => Promise<void>) => {
    if (queued.size >= PREVIEWS_IN_FLIGHT) await Promise.race(queued);
    const running: Promise<void> = task().finally(() => queued.delete(running));
    queued.add(running);
  };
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
    const prefix = `imports/${record.id}/${part.entryId}/`;
    if (!part.objectKey.startsWith(prefix) || !Number.isFinite(stagingKeyTime(part.objectKey))) {
      throw new ImportError(400, "invalid_import_file_parts");
    }
    const finalKey = stagingKey(record.id, part.entryId);
    // Copy to a fresh server-only key before inspecting: a late PUT to the signed URL cannot mutate it.
    const copied = await objects.copy(part.objectKey, finalKey);
    if (!copied.ok) {
      if (copied.error.code === "not_found")
        throw new ImportError(400, "invalid_import_file_parts");
      throw new Error(copied.error.message);
    }
    void objects.delete(part.objectKey).catch(() => {});

    const stored = await objects.readHead(finalKey, HEAD_BYTES);
    if (!stored.ok) {
      void objects.delete(finalKey).catch(() => {});
      throw new Error(stored.error.message);
    }
    const sizeBytes = stored.value.sizeBytes;
    if (sizeBytes !== part.sizeBytes) {
      void objects.delete(finalKey).catch(() => {});
      throw new ImportError(400, "invalid_import_file_parts");
    }

    const root = record.roots.find((root) => root.rootId === entry.selection.rootId);
    const filename = entry.selection.path.split("/").at(-1) || root?.name || "";
    const head = stored.value.head;
    const sample = head.subarray(0, CLASSIFY_BYTES);
    const headProbe =
      /\.docx$/i.test(filename) || /\.html?$/i.test(filename)
        ? null
        : await classifyUpload({ filename, mimeType: "application/octet-stream", bytes: sample });
    const headWasText =
      headProbe !== null && classifyFiletype(headProbe.fileType).kind === "tracked";

    let facts: FileReceipt["facts"];
    let keptAsFile: boolean;
    let aliases: string[] = [];
    let sha256 = part.sha256;

    if (headWasText && sizeBytes <= TRACKED_TEXT_PERFORMANCE_FENCE_BYTES) {
      const whole = await objects.get(finalKey, { maxBytes: sizeBytes });
      if (!whole.ok || whole.value.bytes.byteLength !== sizeBytes)
        throw new Error("Could not read staged import text");
      ({ facts, keptAsFile } = await classify(filename, whole.value.bytes));
      sha256 = createHash("sha256").update(whole.value.bytes).digest("hex");
      if (facts.kind === "note") {
        aliases = frontmatterAliases(
          splitFrontmatter(Buffer.from(whole.value.bytes).toString("utf8")).frontmatter?.text ?? "",
        );
      }
    } else if (headWasText) {
      const split = splitExtension(filename);
      keptAsFile = true;
      facts = {
        kind: "binary",
        filetype: "binary",
        mimeType: headProbe.mimeType,
        name: split.name,
        extension: split.extension,
      };
    } else {
      ({ facts, keptAsFile } = await classify(filename, sample));
    }

    const storageUrl = createObjectStorageUrl(finalKey);
    const inspected = facts.kind === "binary" ? await inspectImageHead(head) : null;
    const candidate: Extract<ReceiptCandidate, { kind: "receipt" }> = {
      kind: "receipt",
      entryId: part.entryId,
      changedAfterPick: part.changedAfterPick ?? false,
      keptAsFile,
      receipt: {
        objectKey: finalKey,
        storageUrl,
        receivedSize: sizeBytes,
        sha256,
        hasPreview: false,
        ...(inspected?.dimensions ? { imageDimensions: inspected.dimensions } : {}),
        facts,
        aliases,
      },
    };
    candidates.push(candidate);
    if (
      facts.kind === "binary" &&
      inspected?.needsPreview &&
      sizeBytes <= PREVIEW_SOURCE_MAX_BYTES
    ) {
      await queuePreview(async () => {
        const whole = await objects.get(finalKey, { maxBytes: sizeBytes });
        if (!whole.ok) {
          previewFailed("decode_failed");
          return;
        }
        const preview = await saveImagePreview({
          objectStore: objects,
          storageUrl,
          bytes: whole.value.bytes,
          onFailure: previewFailed,
        });
        candidate.receipt.hasPreview = preview.hasPreview;
        if (preview.dimensions) candidate.receipt.imageDimensions = preview.dimensions;
        if (preview.previewDimensions)
          candidate.receipt.previewDimensions = preview.previewDimensions;
      });
    }
  }
  await Promise.all(queued);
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
