import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import {
  threadAvailabilityCode,
  throwThreadDeleted,
  throwThreadNotFound,
} from "../../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const chatId = requireRequestId(getQuery(event).chatId, "chatId");
  const existing = await app.threadRepos.threads.findByIdIncludingDeleted(chatId, user.userId);
  if (existing) {
    const code = threadAvailabilityCode(existing, existing.project, user.userId, "read");
    if (code === "thread_deleted") throwThreadDeleted(user.userId, !!existing.project?.deletedAt);
    if (code === "thread_not_found" || existing.projectId !== projectId)
      throwThreadNotFound(user.userId);
  }
  return serializeTransport(await app.chatUploads.list(projectId, chatId, user.userId));
});
