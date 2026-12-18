import { isDraftId } from "@meridian/contracts";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { handleContextReadRequest } from "../../../../../../lib/context-read-route.js";
import { requireRequestId } from "../../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { draft } = getQuery(event);
  if (draft !== undefined && !isDraftId(draft))
    throw createError({ statusCode: 400, message: "Invalid draft" });
  return serializeTransport(
    await handleContextReadRequest(
      {
        fileAccess: app.fileAccess,
        projectRepo: app.projectRepo,
        availability: app.projectContextAvailability,
        liveDocuments: app.liveDocuments,
        chatUploads: app.chatUploads,
        documentSync: app.documentSync,
        links: app.linkScopes,
        objectStore: app.objectStore,
        eventSink: app.eventSink,
      },
      {
        projectId: getRouterParam(event, "projectId") ?? "",
        userId: user.userId,
        documentId: requireRequestId(getRouterParam(event, "documentId"), "documentId"),
        ...(draft ? { draftId: draft } : {}),
      },
    ),
  );
});
