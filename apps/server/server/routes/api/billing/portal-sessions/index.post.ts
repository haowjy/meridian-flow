import type { CreatePortalSessionRequest } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const body = await readBody<CreatePortalSessionRequest>(event);
  if (!body?.returnUrl) {
    throw createError({ statusCode: 400, message: "returnUrl is required" });
  }
  return app.billing.createPortalSession({ userId: user.userId, body });
});
