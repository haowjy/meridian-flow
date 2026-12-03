import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import { requireSpaceRole } from "../domains/projects/index.js";
import type { requireAppUser } from "./auth-gate.js";
import { containerTarget, requireFileGrant, withEditGrants } from "./file-access-http.js";

export async function withAgentImportEdit<T>(
  { app, user }: Awaited<ReturnType<typeof requireAppUser>>,
  { level, projectId }: { level: AgentsLevel; projectId?: string },
  action: () => Promise<T>,
): Promise<T> {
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
  return withEditGrants(app.fileAccess, [grant], action);
}
