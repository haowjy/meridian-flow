import { type ListProjectsResponse, serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery } from "nitro/h3";

import { requireAppUser } from "../../../lib/auth-gate.js";
import { projectDto } from "../../../lib/project-dto.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { projectRepo } = app;
  const { userId } = user;
  const query = getQuery(event);
  const q = typeof query.q === "string" ? query.q.trim() : "";

  const projects = await app.spaceSlugs.withSlugs(
    await projectRepo.listByUser(userId, { search: q }),
  );

  return serializeTransport({
    projects: projects.map(({ documentCount, wordCount, role, ...project }) => ({
      ...projectDto(project),
      documentCount,
      wordCount,
      role,
    })),
  } satisfies ListProjectsResponse);
});
