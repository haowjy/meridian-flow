import { threadSwapPreviewRequestSchema } from "@meridian/contracts/threads";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { AgentSelectionError } from "../../../../domains/packages/index.js";
import { requireThreadOwner } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const thread = await requireThreadOwner(
    { threads: app.threadRepos.threads },
    getRouterParam(event, "threadId") ?? "",
    user.userId,
    { read: true },
  );
  const parsed = threadSwapPreviewRequestSchema.safeParse(await readBody(event));
  if (!parsed.success)
    throw createError({ statusCode: 400, statusMessage: "Invalid thread setup" });

  try {
    return await app.previewThreadSwap(thread, parsed.data, user.userId);
  } catch (error) {
    if (!(error instanceof AgentSelectionError)) throw error;
    throw createError({ statusCode: 400, statusMessage: error.message });
  }
});
