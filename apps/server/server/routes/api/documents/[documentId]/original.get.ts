import { defineEventHandler, getRouterParam } from "nitro/h3";
import type { AppServices } from "../../../../lib/app.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { downloadDocumentOriginal } from "../../../../lib/document-download-route.js";
import { documentTarget, requireFileGrant } from "../../../../lib/file-access-http.js";

type DocumentOriginalRouteServices = {
  documentOriginals: AppServices["documentOriginals"];
  fileAccess: AppServices["fileAccess"];
  objectStore: AppServices["objectStore"];
};

function selectDocumentOriginalRouteServices(app: AppServices): DocumentOriginalRouteServices {
  return {
    documentOriginals: app.documentOriginals,
    fileAccess: app.fileAccess,
    objectStore: app.objectStore,
  };
}

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const services = selectDocumentOriginalRouteServices(app);
  const documentId = getRouterParam(event, "documentId") ?? "";
  await requireFileGrant(services.fileAccess, user.userId, documentTarget(documentId), "read");
  return downloadDocumentOriginal(services, documentId, event);
});
