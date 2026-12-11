import { serializeTransport } from "@meridian/contracts/protocol";
import type { ChatWorkFilter } from "@meridian/contracts/threads";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import {
  getProjectChatFeedPage,
  ProjectChatFeedWorkUnavailableError,
} from "../../../../domains/threads/domain/chat-feed.js";
import { InvalidChatFeedCursorError } from "../../../../domains/threads/domain/chat-feed-page.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { isUuid, parseRequestId } from "../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  const {
    cursor: cursorValue,
    favorite,
    q,
    workId,
    excludeWorkId,
    noWork,
    pinnedFirst,
  } = getQuery(event);
  const parsedWorkId = typeof workId === "string" ? parseRequestId(workId) : null;
  const parsedExcludeWorkId =
    typeof excludeWorkId === "string" ? parseRequestId(excludeWorkId) : null;
  if (favorite !== undefined && favorite !== "true") {
    throw createError({ statusCode: 400, statusMessage: "Invalid Favorites filter" });
  }
  if (noWork !== undefined && noWork !== "true") {
    throw createError({ statusCode: 400, statusMessage: "Invalid noWork filter" });
  }
  if (pinnedFirst !== undefined && pinnedFirst !== "true") {
    throw createError({ statusCode: 400, statusMessage: "Invalid pinnedFirst filter" });
  }
  if (q !== undefined && typeof q !== "string") {
    throw createError({ statusCode: 400, statusMessage: "Invalid chat search" });
  }
  if (workId !== undefined && !parsedWorkId) {
    throw createError({ statusCode: 400, statusMessage: "Invalid Work ID" });
  }
  if (excludeWorkId !== undefined && !parsedExcludeWorkId) {
    throw createError({ statusCode: 400, statusMessage: "Invalid excludeWorkId" });
  }
  if (!isUuid(projectId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid project ID" });
  }
  if (Array.isArray(cursorValue)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid chat feed cursor" });
  }
  const withNoWork = noWork === "true";
  const workFilter: ChatWorkFilter = parsedWorkId
    ? { kind: "work", workId: parsedWorkId, ...(withNoWork ? { includeUnassigned: true } : {}) }
    : parsedExcludeWorkId
      ? {
          kind: "excludeWork",
          workId: parsedExcludeWorkId,
          ...(withNoWork ? { excludeUnassigned: true } : {}),
        }
      : withNoWork
        ? { kind: "unassigned" }
        : { kind: "all" };
  try {
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
    return serializeTransport(
      await getProjectChatFeedPage({
        repository: app.threadRepos.chatFeed,
        works: app.workRepo,
        projectId,
        userId: user.userId,
        cursor: cursorValue,
        favorite: favorite === "true",
        search: q ?? null,
        workFilter,
        pinnedFirst: pinnedFirst === "true",
      }),
    );
  } catch (cause) {
    if (cause instanceof InvalidChatFeedCursorError) {
      throw createError({ statusCode: 400, statusMessage: cause.message });
    }
    if (cause instanceof ProjectChatFeedWorkUnavailableError) {
      throw createError({ statusCode: 404, statusMessage: "Work not found" });
    }
    throw cause;
  }
});
