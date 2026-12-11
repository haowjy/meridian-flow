import type { DocumentId, UserId } from "@meridian/contracts/runtime";
import type { ImageDimensions } from "@meridian/contracts/threads";
import sharp from "sharp";
import type {
  ProjectContextAvailabilityPort,
  UploadIdentityPort,
} from "../../domains/context/index.js";
import { PREVIEW_MIME_TYPE } from "../../domains/file-intake/image-preview.js";
import { type FileAccess, isFileAccessDenied } from "../../domains/file-policy/index.js";
import { type EventSink, emitEvent } from "../../domains/observability/index.js";
import {
  type LinkWindow,
  linkExpirySeconds,
  MediaResolutionError,
  type MediaResolverPort,
  type ResolvedMedia,
} from "../../domains/runtime/index.js";
import type { ObjectStorePort } from "../../domains/storage/index.js";
import { objectStoreKeyFromStorageUrl, previewObjectKey } from "../../domains/storage/index.js";

// Only a type browsers can't draw, or a large JPEG, PNG or WebP, gets a preview; a GIF never does.
const PREVIEW_FREE_TYPES = new Set(["image/gif"]);

const DIMENSION_PROBE_BYTES = 64 * 1024;

// What is read from a stored file is kept for the process, under the file's key and size so a
// replaced file is read again.
const MEMO_LIMIT = 10_000;

function memo<T>() {
  const known = new Map<string, Promise<T>>();
  return (key: string, compute: () => Promise<T>): Promise<T> => {
    let value = known.get(key);
    if (value === undefined) {
      value = compute();
      known.set(key, value);
      if (known.size > MEMO_LIMIT) known.delete(known.keys().next().value as string);
      value.catch(() => known.delete(key));
    }
    return value;
  };
}

export function createContextMediaResolver(deps: {
  fileAccess: Pick<FileAccess, "authorize">;
  identities: UploadIdentityPort;
  availability: ProjectContextAvailabilityPort;
  objects: ObjectStorePort;
  eventSink: EventSink;
}): MediaResolverPort {
  function missingOrFault(error: { code: string; message?: string }): null {
    if (error.code === "not_found") return null;
    throw new MediaResolutionError(`Media storage failed: ${error.code}`);
  }

  async function bytesSource(key: string, mediaType: string, sizeBytes: number) {
    const object = await deps.objects.get(key, { maxBytes: sizeBytes });
    if (!object.ok) return missingOrFault(object.error);
    if (object.value.mimeType.split(";")[0]?.trim().toLowerCase() !== mediaType) return null;
    return { data: Buffer.from(object.value.bytes).toString("base64") };
  }

  async function linkOrBytes(
    key: string,
    mediaType: string,
    sizeBytes: number,
    window: LinkWindow,
  ) {
    const link = await deps.objects.getProviderReadLink(key, {
      signedAt: new Date(window.startMs),
      expiresInSeconds: linkExpirySeconds(window),
    });
    if (!link.ok) return missingOrFault(link.error);
    return link.value === null ? bytesSource(key, mediaType, sizeBytes) : { url: link.value };
  }

  const longSides = memo<number | undefined>();
  const previewSizes = memo<number | null>();

  /** An image's longer side from the start of its file, or undefined when the head doesn't show it. */
  const longSideOf = (key: string, sizeBytes: number) =>
    longSides(`${key}\0${sizeBytes}`, async () => {
      const head = await deps.objects.readHead(key, DIMENSION_PROBE_BYTES);
      if (!head.ok) return missingOrFault(head.error) ?? undefined;
      const { width, height } = await sharp(head.value.head)
        .metadata()
        .catch(() => ({ width: undefined, height: undefined }));
      return width && height ? Math.max(width, height) : undefined;
    });

  /** A file's preview size, or null when it has none. */
  const previewSizeOf = (originalKey: string, originalSize: number) =>
    previewSizes(`${originalKey}\0${originalSize}`, async () => {
      const head = await deps.objects.readHead(previewObjectKey(originalKey), 0);
      if (head.ok) return head.value.sizeBytes;
      missingOrFault(head.error);
      return null;
    });

  async function resolvedMedia(file: {
    key: string;
    mediaType: string;
    sizeBytes: number;
    name: string;
    mayHavePreview: boolean;
    dimensions?: ImageDimensions | null;
    previewDimensions?: ImageDimensions | null;
    window: LinkWindow;
  }): Promise<ResolvedMedia> {
    const previewKey = previewObjectKey(file.key);
    const previewSize = file.mayHavePreview ? await previewSizeOf(file.key, file.sizeBytes) : null;
    const preview: ResolvedMedia["preview"] =
      previewSize === null ? undefined : { mediaType: PREVIEW_MIME_TYPE, sizeBytes: previewSize };
    const storedLongSide = (dims: ImageDimensions | null | undefined) =>
      dims ? Math.max(dims.width, dims.height) : undefined;
    return {
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      name: file.name,
      ...(preview ? { preview } : {}),
      longSide: async (variant) => {
        if (variant === "original") {
          return storedLongSide(file.dimensions) ?? longSideOf(file.key, file.sizeBytes);
        }
        if (!preview) return undefined;
        return storedLongSide(file.previewDimensions) ?? longSideOf(previewKey, preview.sizeBytes);
      },
      source: (variant, transport) => {
        const [key, type, size] =
          variant === "preview" && preview
            ? [previewKey, preview.mediaType, preview.sizeBytes]
            : [file.key, file.mediaType, file.sizeBytes];
        return transport === "link"
          ? linkOrBytes(key, type, size, file.window)
          : bytesSource(key, type, size);
      },
    };
  }

  return {
    diagnose(input) {
      emitEvent(deps.eventSink, {
        level: "info",
        source: "runtime.media-resolver",
        name: "media.omitted",
        correlation: { threadId: input.threadId },
        payload: { projectId: input.projectId, reason: input.reason },
      });
    },
    async resolve(context, part, window) {
      try {
        const reference = part.ref;
        if (part.chatCopy) {
          const mediaType = part.mediaType;
          return resolvedMedia({
            key: part.chatCopy.key,
            mediaType,
            sizeBytes: part.sizeBytes,
            name: part.name,
            mayHavePreview: mediaType.startsWith("image/") && !PREVIEW_FREE_TYPES.has(mediaType),
            dimensions: part.dimensions,
            previewDimensions: part.previewDimensions,
            window,
          });
        }
        if (!("documentId" in reference)) return null;
        const placed = await deps.availability.placed(
          { projectId: context.projectId as never, documentIds: [reference.documentId] },
          { userId: context.actorUserId },
        );
        if (placed.inconsistent.has(reference.documentId))
          throw new MediaResolutionError(`Media resolution is indeterminate: ${reference.uri}`);
        if (!placed.documents.has(reference.documentId)) return null;
        const grant = await deps.fileAccess.authorize(
          { accountId: context.actorUserId as UserId },
          { kind: "document", documentId: reference.documentId as DocumentId },
          "read",
        );
        if (isFileAccessDenied(grant)) return null;
        const identity = await deps.identities.lookupDocument(reference.documentId);
        if (!identity) return null;
        const mediaType = identity.mimeType?.split(";")[0]?.trim().toLowerCase() ?? "";
        const isImage = mediaType.startsWith("image/");
        if ((!isImage && mediaType !== "application/pdf") || !identity.storageUrl) return null;
        if (identity.sizeBytes === null) return null;
        const originalKey = objectStoreKeyFromStorageUrl(identity.storageUrl);
        if (!originalKey) return null;
        return await resolvedMedia({
          key: originalKey,
          mediaType,
          sizeBytes: identity.sizeBytes,
          name: identity.name,
          mayHavePreview: isImage && !PREVIEW_FREE_TYPES.has(mediaType) && identity.hasPreview,
          dimensions: identity.imageDimensions,
          previewDimensions: identity.previewDimensions,
          window,
        });
      } catch (error) {
        if (error instanceof MediaResolutionError) throw error;
        throw new MediaResolutionError("Media resolution failed", { cause: error });
      }
    },
  };
}
