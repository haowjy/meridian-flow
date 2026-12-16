import { type UndoUpdateResponse, undoUpdateRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = undoUpdateRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  return runAgentPackageCommand<UndoUpdateResponse>(
    event,
    auth,
    "agent_update_undo",
    commandId,
    parsed.data,
    async (write) => auth.app.agentImports.undoUpdate(auth.user.userId, parsed.data, write),
    (result) => (result.ok ? "done" : "refused"),
  );
});
