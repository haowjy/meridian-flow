import { type SaveOutcome, saveAgentPackageRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageCommand } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = saveAgentPackageRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  return runAgentPackageCommand<{ outcomes: SaveOutcome[] }>(
    event,
    auth,
    "agent_save",
    commandId,
    parsed.data,
    async (write) =>
      write(async () => ({
        outcomes: await auth.app.agentCatalog.savePackages(auth.user.userId, {
          projectId: parsed.data.projectId,
          packages: [parsed.data],
        }),
      })),
  );
});
