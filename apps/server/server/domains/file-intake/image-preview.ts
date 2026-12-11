import type { ImageDimensions } from "@meridian/contracts/threads";
import sharp from "sharp";
import {
  type ObjectStorePort,
  objectStoreKeyFromStorageUrl,
  previewObjectKey,
  putDerivedObject,
} from "../storage/index.js";
import { sniffMime } from "./mime.js";
import { createProcessPool, WorkerPoolError } from "./process-pool.js";

export type { ImageDimensions };

export const PREVIEW_MIME_TYPE = "image/webp";

/** A preview's longer side in pixels. */
export const PREVIEW_MAX_DIMENSION = 2048;

const CONVERTIBLE = new Set([
  "image/avif",
  "image/bmp",
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
  "image/tiff",
]);

// Browsers draw these, so they get a preview only when larger than one: a model request with many
// images takes only small ones (`manyImages` in the model's media limits).
const RESIZABLE = new Set(["image/jpeg", "image/png", "image/webp"]);

export const PREVIEW_SOURCE_MAX_BYTES = 50 * 1024 * 1024;

export async function measureImageDimensions(bytes: Uint8Array): Promise<ImageDimensions | null> {
  const { width, height, orientation } = await sharp(bytes)
    .metadata()
    .catch(() => ({ width: undefined, height: undefined, orientation: undefined }));
  if (!width || !height || width <= 0 || height <= 0) return null;
  return orientation !== undefined && orientation >= 5
    ? { width: height, height: width }
    : { width, height };
}

/** Measures an image's head and decides whether it needs a preview so small images are not read back whole. */
export async function inspectImageHead(
  head: Uint8Array,
): Promise<{ dimensions: ImageDimensions | null; needsPreview: boolean }> {
  const mime = await sniffMime(head);
  if (mime === null || !mime.startsWith("image/")) return { dimensions: null, needsPreview: false };
  if (CONVERTIBLE.has(mime)) return { dimensions: null, needsPreview: true };
  const dimensions = await measureImageDimensions(head);
  // A head that doesn't show the size is converted, so the whole file is read and `saveImagePreview` decides.
  const needsPreview =
    RESIZABLE.has(mime) &&
    (!dimensions || Math.max(dimensions.width, dimensions.height) > PREVIEW_MAX_DIMENSION);
  return { dimensions, needsPreview };
}

export async function needsPreviewConversion(head: Uint8Array): Promise<boolean> {
  return (await inspectImageHead(head)).needsPreview;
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
  | {
      preview: Uint8Array | null;
      dimensions?: ImageDimensions;
      previewDimensions?: ImageDimensions;
    }
  | { reason: "decode_failed" | "too_large" };

const pool = createProcessPool<PreviewJob, PreviewReply>({
  entry: new URL("./image-preview-worker.ts", import.meta.url),
  size: 2,
  // Retire a child after a HEIC decode failure or OOM; libheif's WASM or heap may be unusable.
  retireAfter: (job, reply) =>
    "reason" in reply &&
    (reply.reason === "too_large" ||
      (reply.reason === "decode_failed" && job.mime.startsWith("image/hei"))),
});

export type ImagePreviewOutput = {
  preview: Uint8Array | null;
  dimensions: ImageDimensions | null;
  previewDimensions: ImageDimensions | null;
};

async function convertInWorker(job: PreviewJob): Promise<ImagePreviewOutput> {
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
          : error.reason === "memory"
            ? "too_large"
            : "decode_failed",
    );
  }
  if ("reason" in reply) throw new ImagePreviewError(reply.reason);
  return {
    preview: reply.preview && new Uint8Array(reply.preview),
    dimensions: reply.dimensions ?? null,
    previewDimensions: reply.previewDimensions ?? null,
  };
}

export async function makeImagePreview(bytes: Uint8Array): Promise<Uint8Array | null> {
  const mime = await sniffMime(bytes);
  if (!mime) return null;
  if (CONVERTIBLE.has(mime))
    return (await convertInWorker({ mime, bytes, maxDimension: PREVIEW_MAX_DIMENSION })).preview;
  return RESIZABLE.has(mime)
    ? (
        await convertInWorker({
          mime,
          bytes,
          maxDimension: PREVIEW_MAX_DIMENSION,
          onlyIfLarger: true,
        })
      ).preview
    : null;
}

export type SavedImagePreview = {
  hasPreview: boolean;
  dimensions: ImageDimensions | null;
  previewDimensions: ImageDimensions | null;
};

export async function saveImagePreview(input: {
  objectStore: Pick<ObjectStorePort, "put" | "readHead" | "delete">;
  storageUrl: string;
  bytes: Uint8Array;
  onFailure?: (reason: ImagePreviewFailureReason) => void;
}): Promise<SavedImagePreview> {
  try {
    const key = objectStoreKeyFromStorageUrl(input.storageUrl);
    if (!key) return { hasPreview: false, dimensions: null, previewDimensions: null };
    const mime = await sniffMime(input.bytes);
    if (!mime?.startsWith("image/"))
      return { hasPreview: false, dimensions: null, previewDimensions: null };
    if (!CONVERTIBLE.has(mime) && !RESIZABLE.has(mime)) {
      return {
        hasPreview: false,
        dimensions: await measureImageDimensions(input.bytes),
        previewDimensions: null,
      };
    }
    const output = await convertInWorker({
      mime,
      bytes: input.bytes,
      maxDimension: PREVIEW_MAX_DIMENSION,
      ...(RESIZABLE.has(mime) ? { onlyIfLarger: true as const } : {}),
    });
    if (!output.preview) {
      return { hasPreview: false, dimensions: output.dimensions, previewDimensions: null };
    }
    const stored = await putDerivedObject(input.objectStore, {
      originalKey: key,
      key: previewObjectKey(key),
      bytes: output.preview,
      mimeType: PREVIEW_MIME_TYPE,
    });
    if (!stored) throw new Error("The preview was not stored");
    return {
      hasPreview: true,
      dimensions: output.dimensions,
      previewDimensions: output.previewDimensions,
    };
  } catch (error) {
    input.onFailure?.(error instanceof ImagePreviewError ? error.reason : "decode_failed");
    return { hasPreview: false, dimensions: null, previewDimensions: null };
  }
}
