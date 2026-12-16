import { undoImportRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { withAgentImportEdit } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const parsed = undoImportRequestSchema.safeParse(await readBody(event));
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid import undo request" });
  return serializeTransport(
    await withAgentImportEdit(auth, parsed.data, () =>
      auth.app.agentImports.undoImport(auth.user.userId, parsed.data),
    ),
  );
});
