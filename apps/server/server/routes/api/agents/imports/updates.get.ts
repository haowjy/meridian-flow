import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = requireRequestId(getQuery(event).projectId, "projectId");
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  return serializeTransport(await app.agentImports.checkUpdates(user.userId, projectId));
});
