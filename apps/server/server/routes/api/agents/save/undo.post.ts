import { type UndoSaveResponse, undoSaveRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = undoSaveRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  return runAgentPackageCommand<UndoSaveResponse>(
    event,
    auth,
    "agent_save_undo",
    commandId,
    parsed.data,
    async (write) => write(() => auth.app.agentCatalog.undoSave(auth.user.userId, parsed.data)),
  );
});
