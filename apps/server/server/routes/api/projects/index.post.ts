import type { CommandId } from "@meridian/contracts";
import { isProjectTemplate, type ProjectDto } from "@meridian/contracts/projects";
import { type CreateProjectRequest, serializeTransport } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody } from "nitro/h3";

import { requireAppUser } from "../../../lib/auth-gate.js";
import { runRouteCommand, splitCommandBody } from "../../../lib/command-route.js";
import { projectDto } from "../../../lib/project-dto.js";
import { parseOptionalRequestId } from "../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const { userId } = user;
  const { commandId, body } = splitCommandBody(await readBody(event)) as {
    commandId: CommandId;
    body: Partial<CreateProjectRequest>;
  };
  if (typeof body.title !== "string" || !body.title.trim()) {
    throw createError({ statusCode: 400, message: "title is required" });
  }
  if (body.template !== undefined && !isProjectTemplate(body.template)) {
    throw createError({ statusCode: 400, message: "Unknown project template" });
  }
  const id = parseOptionalRequestId(body.id, "id") ?? crypto.randomUUID();

  const { project } = await runRouteCommand<{ status: "done"; project: ProjectDto }>(
    app.commands,
    { commandId, userId, projectId: id, kind: "project_create", mintsProject: true, body },
    async () => {
      const created = await app.createProject({
        id,
        userId,
        title: body.title?.trim(),
        description: body.description ?? null,
        template: body.template,
      });
      const slug = await app.spaceSlugs.issue(created.id);
      app.telemetrySink.capture({
        distinctId: userId,
        event: "space_created",
        properties: {
          ...(body.template ? { template: body.template } : {}),
        },
      });
      return {
        status: "done",
        project: projectDto({ ...created, slug }),
      };
    },
    () => undefined,
  );

  event.res.status = 201;
  return serializeTransport(project);
});
