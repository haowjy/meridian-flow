import { packageFolderRequestSchema, type UpdateImportResponse } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageAction } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = packageFolderRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  return runAgentPackageAction<UpdateImportResponse>(
    event,
    auth,
    "agent_update",
    commandId,
    parsed.data,
    async (write) => auth.app.agentImports.update(auth.user.userId, parsed.data, write),
    (result) => (result.ok ? "done" : "refused"),
  );
});
