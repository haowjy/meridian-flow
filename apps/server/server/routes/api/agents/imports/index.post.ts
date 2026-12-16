import { importPackageRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler } from "nitro/h3";
import { withAgentImportEdit } from "../../../../lib/agent-import-http.js";
import { readAgentImportRequest } from "../../../../lib/agent-import-request.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { request, upload } = await readAgentImportRequest(event, importPackageRequestSchema);
  return serializeTransport(
    await withAgentImportEdit(auth, request, () =>
      auth.app.agentImports.import(auth.user.userId, request, upload),
    ),
  );
});
