import { useCallback } from "react";
import { useProjectContextRead } from "@/client/query/useProjectContextRead";
import { LinkChipMedia } from "@/components/app/link-chip/LinkChipMedia";
import { useSignedImage } from "@/lib/use-signed-image";

const MAX_LOCAL_PREVIEWS = 60;

// Bounded LRU of object URLs keyed by intakeId and promoted to documentId on upload finish,
// so uploading -> ready -> sent transitions render without flicker.
const localPreviews = new Map<string, string>();
const urlRefCount = new Map<string, number>();

function setEntry(key: string, url: string): void {
  const existing = localPreviews.get(key);
  if (existing === url) {
    localPreviews.delete(key);
    localPreviews.set(key, url);
    return;
  }
  if (existing) decrement(existing);
  localPreviews.set(key, url);
  urlRefCount.set(url, (urlRefCount.get(url) ?? 0) + 1);
  while (localPreviews.size > MAX_LOCAL_PREVIEWS) {
    const oldestKey = localPreviews.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestUrl = localPreviews.get(oldestKey);
    localPreviews.delete(oldestKey);
    if (oldestUrl) decrement(oldestUrl);
  }
}

function decrement(url: string): void {
  const next = (urlRefCount.get(url) ?? 1) - 1;
  if (next <= 0) {
    urlRefCount.delete(url);
    URL.revokeObjectURL(url);
  } else {
    urlRefCount.set(url, next);
  }
}

export function registerLocalUploadPreview(intakeId: string, file: File): string | null {
  if (!file.type.startsWith("image/") || typeof URL.createObjectURL !== "function") return null;
  const url = URL.createObjectURL(file);
  setEntry(intakeId, url);
  return url;
}

export function promoteLocalUploadPreview(intakeId: string, documentId: string): void {
  const url = localPreviews.get(intakeId);
  if (url) setEntry(documentId, url);
}

export function getLocalUploadPreview(id: string): string | null {
  return localPreviews.get(id) ?? null;
}

const THUMBNAIL_READ_OPTIONS = {
  staleTime: 60_000,
  gcTime: 5 * 60_000,
  refetchOnWindowFocus: false,
} as const;

export function useUploadThumbnailUrl(
  projectId: string | null,
  documentId: string | null,
  enabled: boolean,
): { src: string | null; onLoad: () => void; onError: () => void } {
  const localUrl = documentId ? getLocalUploadPreview(documentId) : null;
  const read = useProjectContextRead(
    projectId ?? "",
    enabled && projectId && documentId && !localUrl ? documentId : null,
    THUMBNAIL_READ_OPTIONS,
  );
  const drawUrl = read.data?.kind === "binary" ? (read.data.drawUrl ?? null) : null;
  const refresh = useCallback(async () => {
    const fresh = await read.refetch();
    return fresh?.kind === "binary" ? fresh.drawUrl : undefined;
  }, [read.refetch]);
  const signed = useSignedImage(localUrl ? null : drawUrl, refresh);

  if (localUrl) return { src: localUrl, onLoad: signed.onLoad, onError: signed.onError };
  return signed;
}

export function UploadChipMedia({
  projectId,
  documentId,
  name,
  fileType,
  isImage,
}: {
  projectId: string | null;
  documentId: string;
  name: string;
  fileType: string;
  isImage: boolean;
}) {
  const thumb = useUploadThumbnailUrl(projectId, documentId, isImage);
  return (
    <LinkChipMedia
      name={name}
      fileType={fileType}
      isImage={isImage}
      thumbnailUrl={thumb.src}
      onThumbnailLoad={thumb.onLoad}
      onThumbnailError={thumb.onError}
    />
  );
}
