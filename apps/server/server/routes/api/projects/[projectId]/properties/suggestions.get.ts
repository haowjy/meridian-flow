import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { readSpacePropertySuggestionsForRoute } from "../../../../../lib/document-properties-route.js";
import { isUuid } from "../../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  if (!isUuid(projectId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid project ID" });
  }
  return serializeTransport(
    await readSpacePropertySuggestionsForRoute(app, {
      userId: user.userId,
      projectId,
    }),
  );
});
