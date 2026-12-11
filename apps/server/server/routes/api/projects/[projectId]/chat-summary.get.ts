import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { getProjectChatSummary } from "../../../../domains/threads/domain/chat-feed.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { isUuid, parseRequestId } from "../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  const { excludeWorkId, noWork } = getQuery(event);
  const parsedExcludeWorkId =
    typeof excludeWorkId === "string" ? parseRequestId(excludeWorkId) : null;
  if (noWork !== undefined && noWork !== "true") {
    throw createError({ statusCode: 400, statusMessage: "Invalid noWork filter" });
  }
  if (excludeWorkId !== undefined && !parsedExcludeWorkId) {
    throw createError({ statusCode: 400, statusMessage: "Invalid excludeWorkId" });
  }
  if (!isUuid(projectId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid project ID" });
  }
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  return serializeTransport(
    await getProjectChatSummary({
      repository: app.threadRepos.chatFeed,
      projectId,
      userId: user.userId,
      excludeWorkId: parsedExcludeWorkId,
      noWork: noWork === "true",
    }),
  );
});
