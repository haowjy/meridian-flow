import { agentsRootOf, importPackageRequestSchema } from "@meridian/contracts/agents";
import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import {
  containerTarget,
  requireFileGrant,
  withEditGrants,
} from "../../../../lib/file-access-http.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const parsed = importPackageRequestSchema.safeParse(await readBody(event));
  if (!parsed.success) throw createError({ statusCode: 400, message: "Invalid import request" });
  const { level, projectId } = parsed.data;
  if (projectId)
    await requireSpaceRole(
      { projects: app.projectRepo },
      projectId,
      user.userId,
      level === "project" ? "edit" : "read",
    );
  const target = await containerTarget(app.workRepo, {
    projectId: projectId ?? "",
    userId: user.userId,
    scheme: agentsRootOf(level).scheme,
    workId: null,
  });
  const grant = await requireFileGrant(app.fileAccess, user.userId, target, "edit");
  return serializeTransport(
    await withEditGrants(app.fileAccess, [grant], () =>
      app.agentImports.import(user.userId, parsed.data),
    ),
  );
});
