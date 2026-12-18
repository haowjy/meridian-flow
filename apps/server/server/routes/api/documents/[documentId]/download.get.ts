import type { DocumentId } from "@meridian/contracts";
import { isDraftId } from "@meridian/contracts";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import type { AppServices } from "../../../../lib/app.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { downloadDocument } from "../../../../lib/document-download-route.js";
import { documentTarget, requireFileGrant } from "../../../../lib/file-access-http.js";

type DocumentDownloadRouteServices = {
  liveDocuments: AppServices["liveDocuments"];
  chatUploads: AppServices["chatUploads"];
  fileAccess: AppServices["fileAccess"];
  uploadIdentity: AppServices["uploadIdentity"];
  objectStore: AppServices["objectStore"];
  documentSync: AppServices["documentSync"];
};

function selectDocumentDownloadRouteServices(app: AppServices): DocumentDownloadRouteServices {
  return {
    liveDocuments: app.liveDocuments,
    chatUploads: app.chatUploads,
    fileAccess: app.fileAccess,
    uploadIdentity: app.uploadIdentity,
    objectStore: app.objectStore,
    documentSync: app.documentSync,
  };
}

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const services = selectDocumentDownloadRouteServices(app);
  const documentId = getRouterParam(event, "documentId") ?? "";
  const { draft } = getQuery(event);
  if (draft !== undefined && !isDraftId(draft))
    throw createError({ statusCode: 400, message: "Invalid draft" });
  await requireFileGrant(
    services.fileAccess,
    user.userId,
    draft
      ? { kind: "draft", documentId: documentId as DocumentId, draftId: draft }
      : documentTarget(documentId),
    "read",
  );
  return downloadDocument(services, documentId, event, draft ?? null);
});
