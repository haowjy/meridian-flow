import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { buildThreadSnapshot, requireThreadOwner } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { threadRepos, threadEventHub, threadRuntime } = app;
  const { userId } = user;
  const threadId = getRouterParam(event, "threadId") ?? "";
  const { limit: rawLimit } = getQuery(event);
  let limit: number | undefined;
  if (rawLimit !== undefined) {
    if (typeof rawLimit !== "string" || !/^\d+$/.test(rawLimit)) {
      throw createError({ statusCode: 400, statusMessage: "Invalid limit" });
    }
    limit = Number(rawLimit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
      throw createError({ statusCode: 400, statusMessage: "Invalid limit" });
    }
  }

  return serializeTransport(
    await threadRepos.readSnapshot(async () => {
      const thread = await requireThreadOwner({ threads: threadRepos.threads }, threadId, userId, {
        read: true,
      });
      return buildThreadSnapshot(
        threadRepos,
        threadEventHub,
        threadRuntime,
        thread.id,
        thread,
        limit !== undefined ? { limit } : undefined,
      );
    }),
  );
});
