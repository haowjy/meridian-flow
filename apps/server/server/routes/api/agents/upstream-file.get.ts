import { savedAgentFileQuerySchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, getQuery } from "nitro/h3";
import { requireSpaceRole } from "../../../domains/projects/index.js";
import { requireAppUser } from "../../../lib/auth-gate.js";
import { parseOptionalRequestId } from "../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const query = getQuery(event);
  const projectId = parseOptionalRequestId(query.projectId, "projectId");
  const file = savedAgentFileQuerySchema.safeParse(query);
  if (
    !file.success ||
    file.data.level === "builtin" ||
    (file.data.level === "project" && !projectId)
  )
    throw createError({
      statusCode: 400,
      message: "level and path are required; project level needs projectId",
    });
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  return app.agentCatalog.upstreamFile(user.userId, {
    level: file.data.level,
    path: file.data.path,
    projectId,
  });
});
