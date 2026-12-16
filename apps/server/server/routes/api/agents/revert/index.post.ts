import { revertPackageRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { throwCommandConflict } from "../../../../lib/command-route.js";
import { CommandConflictError } from "../../../../shared/commands/command-record.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const parsed = revertPackageRequestSchema.safeParse(await readBody(event));
  if (!parsed.success)
    throw createError({ statusCode: 400, message: "Invalid package revert request" });
  try {
    return serializeTransport(
      await app.packageReverts.revert(user.userId, parsed.data, (projectId) =>
        requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "edit"),
      ),
    );
  } catch (cause) {
    if (cause instanceof CommandConflictError) return throwCommandConflict();
    throw cause;
  }
});
