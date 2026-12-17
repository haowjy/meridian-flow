import type { CommandId } from "@meridian/contracts";
import { revertPackageRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageAction } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const parsed = revertPackageRequestSchema.safeParse(await readBody(event));
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid package revert request" });
  const { commandId, ...request } = parsed.data;
  return runAgentPackageAction(
    event,
    auth,
    "agent_revert",
    commandId as CommandId,
    request,
    async (write) =>
      write(await auth.app.packageWorkspace.prepareRevert(auth.user.userId, request)),
  );
});
