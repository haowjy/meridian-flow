import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery } from "nitro/h3";
import { requireSpaceRole } from "../../../domains/projects/index.js";
import { requireAppUser } from "../../../lib/auth-gate.js";
import { parseOptionalRequestId } from "../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = parseOptionalRequestId(getQuery(event).projectId, "projectId");
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const [files, actionHeads] = await Promise.all([
    app.agentCatalog.files(user.userId, { projectId }),
    app.agentCommandHistory.heads(user.userId, projectId),
  ]);
  return serializeTransport({ ...files, actionHeads });
});
