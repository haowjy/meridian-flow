import { inspectImportRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { readAgentImportRequest } from "../../../../lib/agent-import-request.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { request, upload } = await readAgentImportRequest(event, inspectImportRequestSchema);
  const { projectId } = request;
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const result = await app.agentImports.inspect(user.userId, request, upload);
  if (result.ok && upload)
    await app.agentUploadStaging.keep(user.userId, result.pin.commit, upload.bytes);
  return serializeTransport(result);
});
