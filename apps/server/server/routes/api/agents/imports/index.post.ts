import { importPackageRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { withAgentImportEdit } from "../../../../lib/agent-import-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const parsed = importPackageRequestSchema.safeParse(await readBody(event));
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid import request" });
  return serializeTransport(
    await withAgentImportEdit(auth, parsed.data, () =>
      auth.app.agentImports.import(auth.user.userId, parsed.data),
    ),
  );
});
