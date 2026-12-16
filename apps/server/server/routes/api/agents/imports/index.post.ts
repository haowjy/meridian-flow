import { type ImportPackageResponse, importCommandRequestSchema } from "@meridian/contracts/agents";
import { assertBodySize, createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageAction } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  await assertBodySize(event, 2 * 1024 * 1024);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = importCommandRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid import request" });
  return runAgentPackageAction<ImportPackageResponse>(
    event,
    auth,
    "agent_import",
    commandId,
    parsed.data,
    async (write) => {
      const { source, uploadName, ...target } = parsed.data;
      const fields = target;
      const userId = auth.user.userId;
      if (source.kind === "github") {
        return auth.app.agentImports.import(
          userId,
          { ...fields, url: source.url, pin: source.pin },
          undefined,
          write,
        );
      }
      const bytes = await auth.app.agentUploadStaging.read(userId, source.digest);
      if (!bytes || !uploadName)
        return {
          response: {
            ok: false,
            error: { code: "upload-expired", message: "The reviewed ZIP is no longer available." },
          },
        };
      const pin = { commit: source.digest, ref: null, path: "" } as const;
      return auth.app.agentImports.import(
        userId,
        { ...fields, upload: uploadName, pin },
        { name: uploadName, bytes },
        write,
      );
    },
    (result) => (result.ok ? "done" : "refused"),
  );
});
