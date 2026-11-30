import { createError, defineEventHandler } from "nitro/h3";
import { BillingRequestError } from "../../../../domains/billing/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event, "spend");
  try {
    return await app.billing.createPortalSession({ userId: user.userId });
  } catch (error) {
    if (error instanceof BillingRequestError) {
      throw createError({ statusCode: 400, message: error.message });
    }
    throw error;
  }
});
