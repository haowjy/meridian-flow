import {
  type ResetOnboardingResponse,
  resetOnboardingRequestSchema,
} from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";

import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  if (!app.debugPaths) {
    throw createError({ statusCode: 404, message: "Not found" });
  }

  const rawBody = await readBody(event).catch(() => ({}));
  const parsed = resetOnboardingRequestSchema.safeParse(rawBody ?? {});
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: "Invalid onboarding reset request" });
  }

  const target = parsed.data.user ?? user.userId;
  const cleared = await app.users.clearOnboarded(target);
  if (!cleared) {
    throw createError({ statusCode: 404, message: `User not found: ${target}` });
  }

  return {
    userId: cleared.userId,
    email: cleared.email,
    onboardedAt: null,
  } satisfies ResetOnboardingResponse;
});
