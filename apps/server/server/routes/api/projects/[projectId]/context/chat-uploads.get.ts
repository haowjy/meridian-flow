import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireThreadOwner } from "../../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const chatId = requireRequestId(getQuery(event).chatId, "chatId");
  const thread = await requireThreadOwner(app.threadRepos, chatId, user.userId, { read: true });
  if (thread.projectId !== projectId)
    throw createError({ statusCode: 404, message: "Chat not found" });
  return serializeTransport(await app.chatUploads.list(projectId, chatId));
});
