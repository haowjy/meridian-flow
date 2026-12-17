import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { parseOptionalRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const slug = getRouterParam(event, "slug") ?? "";
  const projectId = parseOptionalRequestId(getQuery(event).projectId, "projectId");
  if (projectId)
    await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const { packages } = await app.packageWorkspace.files(user.userId, { projectId });
  const detail = await app.marketplace.getPackageDetail(slug, packages);
  if (!detail) throw createError({ statusCode: 404, message: "Package not found" });
  return serializeTransport(detail);
});
