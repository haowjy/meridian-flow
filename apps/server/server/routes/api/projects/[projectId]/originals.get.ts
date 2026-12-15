import type { ProjectId, UserId } from "@meridian/contracts";
import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = requireRequestId(getRouterParam(event, "projectId"), "projectId") as ProjectId;
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const rows = await app.documentOriginals.listByProjectId(projectId);
  if (rows.length === 0) return serializeTransport({ items: [] });
  const access = await app.fileAccess.listAccess(
    { accountId: user.userId as UserId },
    rows.map((row) => row.documentId),
  );
  return serializeTransport({
    items: rows.filter((row) => access.has(row.documentId)),
  });
});
