import type { CommandId } from "@meridian/contracts";
import { undoRevertRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const parsed = undoRevertRequestSchema.safeParse(await readBody(event));
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid package revert request" });
  const { commandId, revertCommandId } = parsed.data;
  const {
    app,
    user: { userId },
  } = auth;
  const receipt = await app.agentCommandHistory.revert(userId, revertCommandId);
  if (!receipt) throw createError({ statusCode: 404, message: "Package revert not found" });
  const request = { ...receipt.scope, revertCommandId };
  return runAgentPackageCommand(
    event,
    auth,
    "agent_revert_undo",
    commandId as CommandId,
    request,
    (write) => write(() => app.agentCommandHistory.undoRevert(userId, revertCommandId, receipt)),
  );
});
