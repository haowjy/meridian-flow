import { QueryClient, QueryClientContext, useQuery } from "@tanstack/react-query";
import { useCallback, useContext, useRef, useState } from "react";
import { getProjectDocumentRead } from "@/client/api/projects-api";

const MAX_LOCAL_PREVIEWS = 60;
const NOOP_QUERY_CLIENT = new QueryClient();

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

export function useUploadThumbnailUrl(
  projectId: string | null,
  documentId: string | null,
  enabled: boolean,
): { src: string | null; onError: () => void } {
  const queryClient = useContext(QueryClientContext);
  const localUrl = documentId ? getLocalUploadPreview(documentId) : null;
  const shouldFetch = Boolean(enabled && projectId && documentId && !localUrl && queryClient);
  const query = useQuery(
    {
      queryKey: ["projects", projectId ?? "", "context", "read", documentId ?? ""] as const,
      queryFn: ({ signal }) =>
        getProjectDocumentRead(projectId ?? "", documentId ?? "", { signal }),
      enabled: shouldFetch,
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: false,
      retry: 0,
    },
    queryClient ?? NOOP_QUERY_CLIENT,
  );

  const drawUrl = query.data?.kind === "binary" ? (query.data.drawUrl ?? null) : null;
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const refreshUsed = useRef(false);

  const onError = useCallback(() => {
    if (localUrl) return;
    const failed = drawUrl;
    if (!failed) return;
    if (refreshUsed.current) {
      setFailedUrl(failed);
      return;
    }
    refreshUsed.current = true;
    void query.refetch().then((fresh) => {
      const next = fresh.data?.kind === "binary" ? (fresh.data.drawUrl ?? null) : null;
      if (!next || next === failed) setFailedUrl(failed);
    });
  }, [drawUrl, localUrl, query]);

  if (localUrl) return { src: localUrl, onError };
  if (!drawUrl || failedUrl === drawUrl) return { src: null, onError };
  return { src: drawUrl, onError };
}
