import type { ThreadAvailableSkillsResponse } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery } from "nitro/h3";
import { requireSpaceRole } from "../../domains/projects/index.js";
import { requireAppUser } from "../../lib/auth-gate.js";
import { parseOptionalRequestId } from "../../lib/request-id.js";

export default defineEventHandler(async (event): Promise<ThreadAvailableSkillsResponse> => {
  const { app, user } = await requireAppUser(event);
  const projectId = parseOptionalRequestId(getQuery(event).projectId, "projectId");
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const skills = await app.agentCatalog.userSkills(user.userId, { projectId });
  return {
    skills: skills.map(({ slug, name, description }) => ({ slug, name, description })),
  };
});
