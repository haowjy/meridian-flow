import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { readSpacePropertySuggestionsForRoute } from "../../../../../lib/document-properties-route.js";
import { requireRequestId } from "../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  return serializeTransport(
    await readSpacePropertySuggestionsForRoute(app, {
      userId: user.userId,
      projectId: requireRequestId(getRouterParam(event, "projectId"), "projectId"),
    }),
  );
});
