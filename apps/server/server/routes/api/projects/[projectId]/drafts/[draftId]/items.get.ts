import type { ProjectId } from "@meridian/contracts/runtime";
import { defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import {
  handleDraftListRequest,
  selectDraftRouteServices,
} from "../../../../../../lib/draft-review-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { listId } = getQuery(event);
  return handleDraftListRequest(selectDraftRouteServices(app), {
    projectId: (getRouterParam(event, "projectId") ?? "") as ProjectId,
    draft: getRouterParam(event, "draftId") ?? "",
    ...(typeof listId === "string" ? { listId } : {}),
    userId: user.userId,
  });
});
