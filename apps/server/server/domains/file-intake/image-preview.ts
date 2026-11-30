import sharp from "sharp";
import {
  type ObjectStorePort,
  objectStoreKeyFromStorageUrl,
  previewObjectKey,
  putDerivedObject,
} from "../storage/index.js";
import { sniffMime } from "./mime.js";
import { createWorkerPool, WorkerPoolError } from "./worker-pool.js";

export const PREVIEW_MIME_TYPE = "image/webp";

/** A preview's longer side in pixels. */
export const PREVIEW_MAX_DIMENSION = 2048;

const CONVERTIBLE = new Map<string, readonly Buffer[]>([
  ["image/heic", []],
  ["image/heif", []],
  ["image/heic-sequence", []],
  ["image/heif-sequence", []],
  ["image/tiff", ["II*\0", "MM\0*", "II+\0", "MM\0+"].map((prefix) => Buffer.from(prefix))],
]);

async function sniffPreviewMime(bytes: Uint8Array): Promise<string | null> {
  const detected = await sniffMime(bytes);
  if (detected) return detected;
  // Some detectors read beyond the upload head. A signature can select a decoder;
  // the decoder validates the whole image before any preview is stored.
  for (const [mime, prefixes] of CONVERTIBLE) {
    if (prefixes.some((prefix) => prefix.equals(bytes.subarray(0, prefix.length)))) return mime;
  }
  return null;
}

// Browsers draw these, so they get a preview only when larger than one: a model request with many
// images takes only small ones (`manyImages` in the model's media limits).
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

export const PREVIEW_SOURCE_MAX_BYTES = 50 * 1024 * 1024;

/** Whether the file needs a preview, judged from its head so a small image is not read back whole. */
export async function needsPreviewConversion(head: Uint8Array): Promise<boolean> {
  const mime = await sniffPreviewMime(head);
  if (mime === null) return false;
  if (CONVERTIBLE.has(mime)) return true;
  if (!RESIZABLE.has(mime)) return false;
  const { width, height } = await sharp(head)
    .metadata()
    .catch(() => ({ width: undefined, height: undefined }));
  // A head that doesn't show the size is converted, so the whole file is read and `saveImagePreview` decides.
  return !width || !height || Math.max(width, height) > PREVIEW_MAX_DIMENSION;
}

export type ImagePreviewFailureReason =
  | "worker_unavailable"
  | "timeout"
  | "decode_failed"
  | "too_large";

class ImagePreviewError extends Error {
  constructor(readonly reason: ImagePreviewFailureReason) {
    super(`image preview failed: ${reason}`);
  }
}

const JOB_TIMEOUT_MS = 60_000;

export type PreviewJob = {
  mime: string;
  bytes: Uint8Array;
  maxDimension: number;
  onlyIfLarger?: true;
};
export type PreviewReply =
  | { preview: Uint8Array | null }
  | { reason: "decode_failed" | "too_large" };

const pool = createWorkerPool<PreviewJob, PreviewReply>({
  entry: new URL("./image-preview-worker.ts", import.meta.url),
  size: 2,
  maxOldGenerationSizeMb: 256,
  // Retire a worker after a HEIC decode failure; libheif's WASM may be unusable
  retireAfter: (job, reply) =>
    "reason" in reply && reply.reason === "decode_failed" && job.mime.startsWith("image/hei"),
});

async function convertInWorker(job: PreviewJob): Promise<Uint8Array | null> {
  let reply: PreviewReply;
  try {
    reply = await pool.run(job, JOB_TIMEOUT_MS);
  } catch (error) {
    if (!(error instanceof WorkerPoolError)) throw error;
    throw new ImagePreviewError(
      error.reason === "unavailable"
        ? "worker_unavailable"
        : error.reason === "timeout"
          ? "timeout"
          : "decode_failed",
    );
  }
  if ("reason" in reply) throw new ImagePreviewError(reply.reason);
  return reply.preview && new Uint8Array(reply.preview);
}

export async function makeImagePreview(bytes: Uint8Array): Promise<Uint8Array | null> {
  const mime = await sniffPreviewMime(bytes);
  if (!mime) return null;
  if (CONVERTIBLE.has(mime))
    return convertInWorker({ mime, bytes, maxDimension: PREVIEW_MAX_DIMENSION });
  return RESIZABLE.has(mime)
    ? convertInWorker({ mime, bytes, maxDimension: PREVIEW_MAX_DIMENSION, onlyIfLarger: true })
    : null;
}

export async function saveImagePreview(input: {
  objectStore: Pick<ObjectStorePort, "put" | "readHead" | "delete">;
  storageUrl: string;
  bytes: Uint8Array;
  onFailure?: (reason: ImagePreviewFailureReason) => void;
}): Promise<boolean> {
  try {
    const key = objectStoreKeyFromStorageUrl(input.storageUrl);
    if (!key) return false;
    const preview = await makeImagePreview(input.bytes);
    if (!preview) return false;
    const stored = await putDerivedObject(input.objectStore, {
      originalKey: key,
      key: previewObjectKey(key),
      bytes: preview,
      mimeType: PREVIEW_MIME_TYPE,
    });
    if (!stored) throw new Error("The preview was not stored");
    return true;
  } catch (error) {
    input.onFailure?.(error instanceof ImagePreviewError ? error.reason : "decode_failed");
    return false;
  }
}
