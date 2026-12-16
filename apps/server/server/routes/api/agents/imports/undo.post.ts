import { type UndoImportResponse, undoImportRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = undoImportRequestSchema.safeParse(body);
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid import undo request" });
  const {
    app,
    user: { userId },
  } = auth;
  const request = parsed.data;
  return runAgentPackageCommand<UndoImportResponse & { undid?: string }>(
    event,
    auth,
    "agent_import_undo",
    commandId,
    request,
    (write) =>
      app.agentImports.undoImport(userId, request, (effect) =>
        write(async () => {
          const prior = await app.agentCommandHistory.undoOf(
            userId,
            "agent_import_undo",
            request.undo,
          );
          if (prior) return prior;
          const result = await effect();
          return !result.ok ? result : { ...result, undid: request.undo };
        }),
      ),
    (result) => (result.ok ? "done" : "refused"),
  );
});
