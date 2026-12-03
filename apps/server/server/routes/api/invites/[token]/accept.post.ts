import { createError, defineEventHandler, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const token = getRouterParam(event, "token") ?? "";
  if (!/^[A-Za-z0-9_-]{43}$/.test(token))
    throw createError({ statusCode: 404, message: "Space invite not found" });
  return app.spaceSharing.acceptInvite(token, user.userId);
});
