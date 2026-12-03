import { agentsLevelSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, getQuery } from "nitro/h3";
import { requireSpaceRole } from "../../../domains/projects/index.js";
import { requireAppUser } from "../../../lib/auth-gate.js";
import { parseOptionalRequestId } from "../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const query = getQuery(event);
  const projectId = parseOptionalRequestId(query.projectId, "projectId");
  const level = agentsLevelSchema.safeParse(query.level);
  if (!level.success || typeof query.path !== "string" || (level.data === "project" && !projectId))
    throw createError({
      statusCode: 400,
      message: "level and path are required; project level needs projectId",
    });
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  return app.agentCatalog.upstreamFile(user.userId, {
    level: level.data,
    projectId,
    path: query.path,
  });
});
