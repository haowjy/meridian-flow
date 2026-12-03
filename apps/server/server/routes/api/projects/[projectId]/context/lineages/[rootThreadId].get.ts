import { serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../../domains/projects/index.js";
import { requireThreadOwner } from "../../../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const rootThreadId = requireRequestId(getRouterParam(event, "rootThreadId"), "rootThreadId");
  const thread = await requireThreadOwner(app.threadRepos, rootThreadId, user.userId, {
    read: true,
    includeDeleted: true,
  });
  if (thread.projectId !== projectId || thread.rootThreadId !== rootThreadId)
    throw createError({ statusCode: 404, message: "Chat not found" });
  const lineage = await app.contextPorts.lineages.byId(projectId, rootThreadId);
  if (!lineage) throw createError({ statusCode: 404, message: "Chat not found" });
  return serializeTransport({
    rootThreadId: lineage.rootThreadId,
    rootThreadRef: lineage.rootThreadRef,
    title: lineage.title ?? null,
  });
});
