import type { H3Event } from "nitro/h3";
import { createError, getRouterParam } from "nitro/h3";
import { ImportError } from "../domains/import/index.js";
import { requireSpaceRole } from "../domains/projects/index.js";
import { requireAppUser } from "./auth-gate.js";
import { containerTarget, requireFileGrant, withEditGrants } from "./file-access-http.js";
import type { UserLimit } from "./rate-limit.js";
import { requireRequestId } from "./request-id.js";
export async function resolveImportRoute(event: H3Event, limit?: UserLimit) {
  const { app, user } = await requireAppUser(event, limit);
  const projectId = requireRequestId(getRouterParam(event, "projectId"), "projectId");
  await requireSpaceRole(
    { projects: app.projectRepo },
    projectId,
    user.userId,
    event.req.method === "GET" ? "read" : "edit",
  );
  const service = app.imports(projectId, user.userId);
  async function execute<T>(run: () => Promise<T>) {
    try {
      return await run();
    } catch (error) {
      if (error instanceof ImportError)
        throw createError({
          statusCode: error.statusCode,
          message: error.code,
          data: { code: error.code, ...(error.params ? { params: error.params } : {}) },
        });
      throw error;
    }
  }
  return {
    projectId,
    service,
    userId: user.userId,
    read: execute,
    importId: () => requireRequestId(getRouterParam(event, "importId"), "importId"),
    async write<T>(run: () => Promise<T>) {
      const grants = await Promise.all(
        (["space"] as const).map(async (scheme) =>
          requireFileGrant(
            app.fileAccess,
            user.userId,
            await containerTarget(app.workRepo, {
              projectId,
              userId: user.userId,
              scheme,
              path: "",
              workId: null,
            }),
            "edit",
          ),
        ),
      );
      return execute(() => withEditGrants(app.fileAccess, grants, run));
    },
  };
}
