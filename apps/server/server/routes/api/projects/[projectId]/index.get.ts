import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { projectDto } from "../../../../lib/project-dto.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { projectRepo } = app;
  const { userId } = user;
  const key = getRouterParam(event, "projectId") ?? "";
  // The one API path that takes a slug: the app resolves a URL's Space key with it.
  const projectId = (await app.spaceSlugs.resolve(key))?.projectId ?? key;

  const project = await requireSpaceRole({ projects: projectRepo }, projectId, userId, "read");
  const [slugged] = await app.spaceSlugs.withSlugs([project]);
  return serializeTransport(projectDto(slugged ?? { ...project, slug: null }));
});
