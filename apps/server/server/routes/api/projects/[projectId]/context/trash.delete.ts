import type { EmptyTrashResponse } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../../lib/request-id.js";

export default defineEventHandler(async (event): Promise<EmptyTrashResponse> => {
  const { app, user } = await requireAppUser(event);
  const projectId = requireRequestId(getRouterParam(event, "projectId"), "projectId");
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "edit");
  const body = await readBody<{ entries?: unknown }>(event);
  if (!Array.isArray(body?.entries)) {
    throw createError({ statusCode: 400, message: "Expected confirmed Trash entries" });
  }
  const entries = body.entries.map((entry: unknown) => {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("deleteId" in entry) ||
      typeof entry.deleteId !== "string" ||
      !entry.deleteId
    ) {
      throw createError({ statusCode: 400, message: "Expected a Trash delete record ID" });
    }
    return {
      nodeId: requireRequestId("nodeId" in entry ? entry.nodeId : undefined, "nodeId"),
      deleteId: entry.deleteId,
    };
  });
  return app.documentTrash.empty(projectId, entries, user.userId);
});
