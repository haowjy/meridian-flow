import {
  classifyFiletype,
  type Filetype,
  splitExtension,
  storedExtensionMime,
  textEncodingOf,
} from "@meridian/contracts/protocol";
import { createObjectStorageUrl, type ObjectStorePort } from "../storage/index.js";
import { classifyUpload } from "./classify.js";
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

export function decodeText(bytes: Uint8Array): string | null {
  const encoding = textEncodingOf(bytes);
  return encoding === null ? null : new TextDecoder(encoding).decode(bytes);
}

function isRasterImageName(filename: string): boolean {
  const mime = storedExtensionMime(splitExtension(filename).extension);
  return mime?.startsWith("image/") === true && mime !== "image/svg+xml";
}

type IngestStoredObjectInput = {
  objectStore: ObjectStorePort;
  /** Incoming key to seal into `finalKey`. Omit when bytes are already sealed at `finalKey`. */
  incomingKey?: string;
  finalKey: string;
  filename: string;
  sizeBytes: number;
  declaredMimeType?: string;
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

  let fileType: Filetype;
  let mimeType: string;
  let sniffed: string | null;
  let keptAsFile = false;
  if (isDocx) {
    fileType = "markdown";
    mimeType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    sniffed = null;
  } else if (isEpub) {
    fileType = "binary";
    mimeType = "application/epub+zip";
    sniffed = null;
  } else {
    ({ fileType, mimeType, sniffed, keptAsFile } = await classifyUpload({
      filename: input.filename,
      mimeType: declaredMime,
      bytes: sample,
      sizeBytes: input.sizeBytes,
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
  const storageUrl = createObjectStorageUrl(input.finalKey);

  let text: string | null = null;
  let textBytes: Uint8Array | null = null;
  let hasPreview = false;
  let imageDimensions: ImageDimensions | null = null;
  let previewDimensions: ImageDimensions | null = null;
  let unreadable = false;

  if (headWasText) {
    // The head was text and the file is within the tracked-text limit: the whole file decides.
    const whole = await input.objectStore.get(input.finalKey, { maxBytes: input.sizeBytes });
    if (!whole.ok || whole.value.bytes.byteLength !== input.sizeBytes) {
      return { ok: false, error: "storage_failed" };
    }
    ({ fileType, mimeType, keptAsFile } = await classifyUpload({
      filename: input.filename,
      mimeType: declaredMime,
      bytes: whole.value.bytes,
    }));
    if (classifyFiletype(fileType).kind === "tracked") {
      text = decodeText(whole.value.bytes);
      textBytes = whole.value.bytes;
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
        (isRasterImageName(input.filename) ||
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
