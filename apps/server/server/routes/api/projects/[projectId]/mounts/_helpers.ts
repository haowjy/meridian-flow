import type { SpaceRole } from "@meridian/contracts/projects";
import { createError, getRouterParam, type H3Event } from "nitro/h3";
import { requireSpaceRole } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";

export async function mountScope(event: H3Event, minimumRole?: SpaceRole) {
  const { app, user } = await requireAppUser(event);
  const spaceId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole(
    { projects: app.projectRepo },
    spaceId,
    user.userId,
    minimumRole ?? (event.req.method === "GET" ? "read" : "edit"),
  );
  return { mounts: app.spaceMounts, scope: { spaceId, userId: user.userId } };
}

export function mountNotFound(): never {
  throw createError({ statusCode: 404, message: "Space mount not found" });
}
