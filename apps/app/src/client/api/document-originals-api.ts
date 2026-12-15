import { getJson } from "./http-client";

export type DocumentOriginalSummary = {
  documentId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export function documentOriginalUrl(documentId: string): string {
  return `/api/documents/${encodeURIComponent(documentId)}/original`;
}

export function fetchProjectOriginals(
  projectId: string,
  signal?: AbortSignal,
): Promise<{ items: DocumentOriginalSummary[] }> {
  return getJson<{ items: DocumentOriginalSummary[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/originals`,
    signal ? { signal } : undefined,
  );
}

export function triggerDocumentOriginalDownload(documentId: string, filename: string): void {
  const link = document.createElement("a");
  link.href = documentOriginalUrl(documentId);
  link.download = filename;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
}
