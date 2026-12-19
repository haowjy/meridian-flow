import type { AuthMeResponse } from "@meridian/contracts/protocol";
import { defineEventHandler } from "nitro/h3";
import { requireAppUserFromRequest } from "../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUserFromRequest(event.req);
  const onboardedAt = await app.users.findOnboardedAt(user.userId);
  return { user: { ...user, onboardedAt } } satisfies AuthMeResponse;
});
