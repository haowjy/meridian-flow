import type { DocumentId, DraftId } from "@meridian/contracts";
import { readSegment } from "@meridian/contracts/protocol";
import { createError, type H3Event, sendRedirect, setHeader } from "nitro/h3";
import { objectStoreKeyFromStorageUrl } from "../domains/storage/index.js";
import { LIVE_TREE } from "../domains/tree/tree-view.js";
import type { AppServices } from "./app.js";
import { attachmentDisposition } from "./attachment-disposition.js";

export async function downloadDocument(
  services: Pick<AppServices, "liveDocuments" | "chatUploads" | "objectStore" | "documentSync">,
  documentId: string,
  event: H3Event,
  draftId: DraftId | null,
) {
  const found = await services.liveDocuments.findById(
    draftId ? { kind: "draft", draftId } : LIVE_TREE,
    documentId as DocumentId,
  );
  const upload =
    found.kind !== "found" ? await services.chatUploads.byDocumentId(documentId) : null;
  const document =
    found.kind === "found"
      ? found.document
      : upload && {
          name: readSegment(upload.path).name,
          fileType: upload.filetype,
          storageUrl: upload.storageUrl,
        };
  if (!document) throw createError({ statusCode: 404, message: "Document not found" });
  const disposition = attachmentDisposition(document.name);
  if (document.storageUrl) {
    const key = objectStoreKeyFromStorageUrl(document.storageUrl);
    if (!key) throw createError({ statusCode: 500, message: "Document storage URL is invalid" });
    const signed = await services.objectStore.getSignedUrl(key, {
      contentDisposition: disposition,
    });
    if (!signed.ok)
      throw createError({
        statusCode: signed.error.code === "not_found" ? 404 : 502,
        message: signed.error.message,
      });
    setHeader(event, "Cache-Control", "no-store");
    return sendRedirect(event, signed.value, 302);
  }
  const read = await services.documentSync.readAsMarkdown(documentId);
  if (!read.ok) {
    setHeader(event, "Retry-After", "5");
    throw createError({
      statusCode: 503,
      message: "The document couldn't be read right now. Try the download again.",
      data: { retryable: true },
    });
  }
  setHeader(event, "Content-Type", "text/markdown; charset=utf-8");
  setHeader(event, "Content-Disposition", disposition);
  return read.value;
}

export async function downloadDocumentOriginal(
  services: Pick<AppServices, "documentOriginals" | "objectStore">,
  documentId: string,
  event: H3Event,
) {
  const original = await services.documentOriginals.findByDocumentId(documentId as DocumentId);
  if (!original) throw createError({ statusCode: 404, message: "Original file not found" });
  const key = objectStoreKeyFromStorageUrl(original.storageUrl);
  if (!key) throw createError({ statusCode: 500, message: "Original file storage URL is invalid" });
  const signed = await services.objectStore.getSignedUrl(key, {
    contentDisposition: attachmentDisposition(original.filename),
  });
  if (!signed.ok)
    throw createError({
      statusCode: signed.error.code === "not_found" ? 404 : 502,
      message: signed.error.message,
    });
  setHeader(event, "Cache-Control", "no-store");
  return sendRedirect(event, signed.value, 302);
}
