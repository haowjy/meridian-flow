import type { ProjectId } from "@meridian/contracts/runtime";
import { defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import {
  handleDraftListRequest,
  selectDraftRouteServices,
} from "../../../../../lib/draft-review-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { draft, listId } = getQuery(event);
  const projectId = (getRouterParam(event, "projectId") ?? "") as ProjectId;
  if (draft === undefined) {
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
    return { drafts: await app.documentSync.workDrafts.listProject(projectId, user.userId) };
  }
  return handleDraftListRequest(selectDraftRouteServices(app), {
    projectId,
    draft: String(draft),
    ...(typeof listId === "string" ? { listId } : {}),
    userId: user.userId,
  });
});
