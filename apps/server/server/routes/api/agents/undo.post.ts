import { undoAgentPackageRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = undoAgentPackageRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  const { originalCommandId } = parsed.data;
  const { userId } = auth.user;
  const history = auth.app.agentCommandHistory;
  const scope = await history.scope(userId, originalCommandId);
  if (!scope) throw createError({ statusCode: 404, message: "Package command not found" });
  const request = { ...scope, ...parsed.data };
  return runAgentPackageCommand<Awaited<ReturnType<typeof history.undo>>>(
    event,
    auth,
    "agent_undo",
    commandId,
    request,
    (write) => write(() => history.undo(userId, originalCommandId)),
    undefined,
    ({ changed, kept }) => ({ changed, kept }),
  );
});
