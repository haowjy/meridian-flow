import type { ProjectId } from "@meridian/contracts/runtime";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { canViewDraft } from "../../../../../shared/space-visibility.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = (getRouterParam(event, "projectId") ?? "") as ProjectId;
  const { role } = await requireSpaceRole(
    { projects: app.projectRepo },
    projectId,
    user.userId,
    "read",
  );
  if (!canViewDraft(role)) return { drafts: [] };
  return { drafts: await app.documentSync.workDrafts.listProject(projectId, user.userId) };
});
