import type { ProjectId } from "@meridian/contracts/runtime";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = (getRouterParam(event, "projectId") ?? "") as ProjectId;
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  return { drafts: await app.documentSync.workDrafts.listProject(projectId, user.userId) };
});
