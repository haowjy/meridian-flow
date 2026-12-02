import { createError, getRouterParam, type H3Event } from "nitro/h3";
import { requireProjectOwner } from "../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";

export async function mountScope(event: H3Event) {
  const { app, user } = await requireAppUser(event);
  const spaceId = getRouterParam(event, "projectId") ?? "";
  await requireProjectOwner({ projects: app.projectRepo }, spaceId, user.userId);
  return { mounts: app.spaceMounts, scope: { spaceId, userId: user.userId } };
}

export function mountNotFound(): never {
  throw createError({ statusCode: 404, message: "Space mount not found" });
}
