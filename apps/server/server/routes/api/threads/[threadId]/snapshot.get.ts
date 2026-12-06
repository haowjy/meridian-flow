import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { buildThreadSnapshot, requireThreadOwner } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { threadRepos, threadEventHub, threadRuntime } = app;
  const { userId } = user;
  const threadId = getRouterParam(event, "threadId") ?? "";

  return serializeTransport(
    await threadRepos.readSnapshot(async () => {
      const thread = await requireThreadOwner({ threads: threadRepos.threads }, threadId, userId, {
        read: true,
      });
      return buildThreadSnapshot(threadRepos, threadEventHub, threadRuntime, thread.id, thread);
    }),
  );
});
