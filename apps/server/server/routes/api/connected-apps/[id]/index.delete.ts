import { createError, defineEventHandler, getRouterParam, setResponseStatus } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const id = requireRequestId(getRouterParam(event, "id"), "id");
  const revoked = await app.connectedApps.revoke(user.userId, id);
  if (!revoked) {
    throw createError({ statusCode: 404, message: "Connected app not found" });
  }
  setResponseStatus(event, 204);
  return null;
});
