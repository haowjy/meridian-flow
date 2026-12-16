import { type SpaceDocumentStatsResponse, serializeTransport } from "@meridian/contracts/protocol";
import type { UserId } from "@meridian/contracts/runtime";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = requireRequestId(getRouterParam(event, "projectId"), "projectId");
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const [projectRows, accountRows] = await Promise.all([
    app.documentSync.readListDocumentStats({
      kind: "project",
      projectId,
    }),
    app.documentSync.readListDocumentStats({
      kind: "account",
      userId: user.userId,
    }),
  ]);
  const rows = [...projectRows, ...accountRows];
  if (rows.length === 0) {
    return serializeTransport<SpaceDocumentStatsResponse>({ stats: {} });
  }
  const access = await app.fileAccess.listAccess(
    { accountId: user.userId as UserId },
    rows.map((row) => row.id),
  );
  const stats: SpaceDocumentStatsResponse["stats"] = {};
  for (const row of rows) {
    if (!access.has(row.id)) continue;
    stats[row.id] = {
      updatedAt: row.updatedAt.toISOString(),
      ...(row.wordCount !== null ? { wordCount: row.wordCount } : {}),
      ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
    };
  }
  return serializeTransport<SpaceDocumentStatsResponse>({ stats });
});
