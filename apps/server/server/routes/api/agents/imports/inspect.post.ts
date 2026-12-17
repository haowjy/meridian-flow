import { inspectImportRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler } from "nitro/h3";
import { hasSpaceRole, requireSpaceRole } from "../../../../domains/projects/index.js";
import { readAgentImportRequest } from "../../../../lib/agent-import-request.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { request, upload } = await readAgentImportRequest(event, inspectImportRequestSchema);
  const { projectId } = request;
  const project = projectId
    ? await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read")
    : undefined;
  const result = await app.agentImports.inspect(
    user.userId,
    request,
    upload,
    !!project && hasSpaceRole(project.role, "edit"),
  );
  if (result.ok && upload)
    await app.agentUploadStaging.keep(user.userId, result.revision.commit, upload.bytes);
  return serializeTransport(result);
});
