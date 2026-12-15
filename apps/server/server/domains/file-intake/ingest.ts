import {
  classifyFiletype,
  type Filetype,
  filetypeForKnownPath,
} from "@meridian/contracts/protocol";
import { createObjectStorageUrl, type ObjectStorePort } from "../storage/index.js";
import { classifyUpload, TRACKED_TEXT_PERFORMANCE_FENCE_BYTES } from "./classify.js";
import {
  type ImageDimensions,
  type ImagePreviewFailureReason,
  inspectImageHead,
  PREVIEW_SOURCE_MAX_BYTES,
  saveImagePreview,
} from "./image-preview.js";
import { isPdfHeadReadable } from "./pdf-check.js";

// Enough of an image's start to read dimensions past EXIF; file type is judged from CLASSIFY_BYTES.
const HEAD_BYTES = 64 * 1024;
const CLASSIFY_BYTES = 8 * 1024;
const BINARY_IMAGE_EXT = /\.(?:heic|heif|avif|webp|gif|bmp|tiff?|png|jpe?g)$/i;

export function decodeText(bytes: Uint8Array): string | null {
  const label =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

type IngestStoredObjectInput = {
  objectStore: ObjectStorePort;
  /** Incoming key to seal into `finalKey`. Omit when bytes are already sealed at `finalKey`. */
  incomingKey?: string;
  finalKey: string;
  filename: string;
  sizeBytes: number;
  declaredMimeType?: string;
  /** Treat `.html`/`.htm` as binary files rather than tracked documents. */
  keepHtmlAsFile?: boolean;
  /** Recognize `.docx` as kind `"docx"` rather than binary. */
  recognizeDocx?: boolean;
  /** Recognize `.epub` as kind `"epub"` rather than binary. */
  recognizeEpub?: boolean;
  onPreviewFailure?: (reason: ImagePreviewFailureReason) => void;
};

type IngestedKind = "note" | "code" | "docx" | "epub" | "binary";

type IngestedStoredObject = {
  kind: IngestedKind;
  fileType: Filetype;
  mimeType: string;
  sizeBytes: number;
  storageUrl: string;
  keptAsFile: boolean;
  text: string | null;
  textBytes: Uint8Array | null;
  hasPreview: boolean;
  imageDimensions: ImageDimensions | null;
  previewDimensions: ImageDimensions | null;
  unreadable: boolean;
};

type IngestStoredObjectError = "not_found" | "size_mismatch" | "storage_failed";

type IngestStoredObjectResult =
  | { ok: true; value: IngestedStoredObject }
  | { ok: false; error: IngestStoredObjectError };

export async function ingestStoredObject(
  input: IngestStoredObjectInput,
): Promise<IngestStoredObjectResult> {
  const sourceKey = input.incomingKey ?? input.finalKey;
  const stored = await input.objectStore.readHead(sourceKey, HEAD_BYTES);
  if (!stored.ok) {
    return { ok: false, error: stored.error.code === "not_found" ? "not_found" : "storage_failed" };
  }
  if (stored.value.sizeBytes !== input.sizeBytes) {
    return { ok: false, error: "size_mismatch" };
  }

  const head = stored.value.head;
  const sample = head.subarray(0, CLASSIFY_BYTES);
  const declaredMime = input.declaredMimeType ?? "application/octet-stream";
  const isDocx = Boolean(input.recognizeDocx && /\.docx$/i.test(input.filename));
  const isEpub = Boolean(input.recognizeEpub && /\.epub$/i.test(input.filename));
  const isHtml = Boolean(input.keepHtmlAsFile && /\.html?$/i.test(input.filename));

  let fileType: Filetype;
  let mimeType: string;
  let sniffed: string | null;
  if (isDocx) {
    fileType = "markdown";
    mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    sniffed = null;
  } else if (isEpub) {
    fileType = "binary";
    mimeType = "application/epub+zip";
    sniffed = null;
  } else if (isHtml) {
    fileType = "binary";
    mimeType = "text/html";
    sniffed = null;
  } else {
    ({ fileType, mimeType, sniffed } = await classifyUpload({
      filename: input.filename,
      mimeType: declaredMime,
      bytes: sample,
    }));
  }

  // Seal incoming -> final in one copy carrying the sniffed Content-Type; ifMatch prevents a late
  // PUT to the signed URL from substituting bytes between head read and copy.
  if (input.incomingKey) {
    const copied = await input.objectStore.copy(input.incomingKey, input.finalKey, {
      mimeType,
      ...(stored.value.etag ? { ifMatch: stored.value.etag } : {}),
    });
    if (!copied.ok) {
      return {
        ok: false,
        error: copied.error.code === "not_found" ? "not_found" : "storage_failed",
      };
    }
  }

  const headWasText = !isDocx && !isEpub && classifyFiletype(fileType).kind === "tracked";
  const declaredByPath = filetypeForKnownPath(input.filename);
  const storageUrl = createObjectStorageUrl(input.finalKey);

  let text: string | null = null;
  let textBytes: Uint8Array | null = null;
  let keptAsFile =
    isHtml ||
    (!isDocx &&
      !isEpub &&
      !headWasText &&
      !sniffed &&
      declaredByPath !== null &&
      classifyFiletype(declaredByPath).kind === "tracked");
  let hasPreview = false;
  let imageDimensions: ImageDimensions | null = null;
  let previewDimensions: ImageDimensions | null = null;
  let unreadable = false;

  if (headWasText) {
    if (input.sizeBytes <= TRACKED_TEXT_PERFORMANCE_FENCE_BYTES) {
      const whole = await input.objectStore.get(input.finalKey, { maxBytes: input.sizeBytes });
      if (!whole.ok || whole.value.bytes.byteLength !== input.sizeBytes) {
        return { ok: false, error: "storage_failed" };
      }
      const decoded = decodeText(whole.value.bytes);
      if (decoded === null) {
        fileType = "binary";
        keptAsFile = true;
      } else {
        const full = await classifyUpload({
          filename: input.filename,
          mimeType: declaredMime,
          bytes: whole.value.bytes,
        });
        fileType = full.fileType;
        mimeType = full.mimeType;
        if (classifyFiletype(fileType).kind === "tracked") {
          text = decoded;
          textBytes = whole.value.bytes;
        } else {
          keptAsFile = true;
        }
      }
    } else {
      fileType = "binary";
      keptAsFile = true;
    }
  } else if (!isDocx && !isEpub) {
    if (fileType === "pdf") {
      unreadable = !isPdfHeadReadable(head, input.sizeBytes);
    } else {
      const inspected = await inspectImageHead(head);
      imageDimensions = inspected.dimensions;
      if (input.sizeBytes <= PREVIEW_SOURCE_MAX_BYTES && inspected.needsPreview) {
        const whole = await input.objectStore.get(input.finalKey, { maxBytes: input.sizeBytes });
        if (!whole.ok || whole.value.bytes.byteLength !== input.sizeBytes) {
          input.onPreviewFailure?.("decode_failed");
        } else {
          const preview = await saveImagePreview({
            objectStore: input.objectStore,
            storageUrl,
            bytes: whole.value.bytes,
            onFailure: (reason) => {
              if (reason === "decode_failed") unreadable = true;
              input.onPreviewFailure?.(reason);
            },
          });
          hasPreview = preview.hasPreview;
          imageDimensions = preview.dimensions ?? imageDimensions;
          previewDimensions = preview.previewDimensions;
        }
      }
      // A file named or declared as a raster image whose bytes carry no image signature.
      if (
        sniffed === null &&
        (BINARY_IMAGE_EXT.test(input.filename) ||
          (mimeType.startsWith("image/") && mimeType !== "image/svg+xml"))
      ) {
        unreadable = true;
      }
    }
  }

  const tracked = classifyFiletype(fileType);
  const kind: IngestedKind = isDocx
    ? "docx"
    : isEpub
      ? "epub"
      : tracked.kind === "tracked"
        ? tracked.schemaType === "code"
          ? "code"
          : "note"
        : "binary";

  return {
    ok: true,
    value: {
      kind,
      fileType,
      mimeType,
      sizeBytes: input.sizeBytes,
      storageUrl,
      keptAsFile,
      text,
      textBytes,
      hasPreview,
      imageDimensions,
      previewDimensions,
      unreadable,
    },
  };
}
