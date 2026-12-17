import { saveAgentPackageRequestSchema } from "@meridian/contracts/agents";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { runAgentPackageAction } from "../../../../lib/agent-package-http.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";

export default defineEventHandler(async (event) => {
  const auth = await requireAppUser(event);
  const { commandId, body } = splitCommandBody(await readBody(event));
  const parsed = saveAgentPackageRequestSchema.safeParse(body);
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid package command" });
  const { path, ...scope } = parsed.data;
  return runAgentPackageAction(event, auth, "agent_save", commandId, parsed.data, (write) =>
    write(() =>
      auth.app.packageWorkspace.savePackage(auth.user.userId, {
        ...scope,
        paths: path ? [path] : undefined,
      }),
    ),
  );
});
