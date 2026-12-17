import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { debugPathsEnabled } from "../../../../lib/env.js";

export default defineEventHandler(async (event) => {
  if (!debugPathsEnabled) {
    throw createError({ statusCode: 404, message: "Not found" });
  }
  const { app } = await requireAppUser(event);
  return serializeTransport(await app.marketplace.syncCurated());
});
