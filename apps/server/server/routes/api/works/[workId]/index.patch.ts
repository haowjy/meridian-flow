import type { CommandId } from "@meridian/contracts";
import { serializeTransport } from "@meridian/contracts/protocol";
import type { UpdateWorkRequest } from "@meridian/contracts/works";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { splitCommandBody } from "../../../../lib/command-route.js";
import { requireRequestId } from "../../../../lib/request-id.js";
import { workAnswer } from "../../../../lib/work-command.js";
import { updateWorkMetadataForWriter } from "../../../../lib/work-metadata-route.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const workId = requireRequestId(getRouterParam(event, "workId"), "workId");
  const { commandId, body } = splitCommandBody(await readBody(event)) as {
    commandId: CommandId;
    body: Partial<Record<keyof UpdateWorkRequest, unknown>> & Record<string, unknown>;
  };
  if (body.name !== undefined && typeof body.name !== "string") {
    throw createError({ statusCode: 400, message: "name must be a string" });
  }
  if (body.goal !== undefined && typeof body.goal !== "string") {
    throw createError({ statusCode: 400, message: "goal must be a string" });
  }
  if (body.status !== undefined && body.status !== null && typeof body.status !== "string") {
    throw createError({ statusCode: 400, message: "status must be a string or null" });
  }

  const answer = await updateWorkMetadataForWriter(
    {
      commands: app.commands,
      works: app.workRepo,
      projects: app.projectRepo,
      workContextNotices: app.workContextNotices,
    },
    {
      commandId,
      workId,
      userId: user.userId,
      name: body.name as string | undefined,
      goal: body.goal as string | undefined,
      status: body.status as string | null | undefined,
    },
  );
  const updated = workAnswer(answer);
  await app.projectWakeHub.publish({ type: "project-works-hint", projectId: updated.projectId });
  return serializeTransport(updated);
});
