import type { CommandId, ProjectId } from "@meridian/contracts";
import {
  type CompleteOnboardingResponse,
  completeOnboardingBodySchema,
  serializeTransport,
} from "@meridian/contracts/protocol";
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
    body: Record<string, unknown>;
  };

  const parsed = completeOnboardingBodySchema.safeParse(body);
  if (!parsed.success) {
    throw createError({ statusCode: 400, message: "Invalid onboarding request" });
  }

  const projectId = (parseOptionalRequestId(parsed.data.id, "id") ??
    crypto.randomUUID()) as ProjectId;
  const personalSpace = await app.ensurePersonalSpace(userId);

  const { result } = await runRouteCommand<{
    status: "done";
    result: CompleteOnboardingResponse;
  }>(
    app.commands,
    {
      commandId,
      userId,
      projectId,
      kind: "onboarding_complete",
      mintsProject: true,
      body: parsed.data,
      writeAccounts: [userId],
      writeProjects: [projectId, personalSpace.id],
    },
    async () => {
      const completed = await app.completeOnboarding({
        projectId,
        personalSpaceId: personalSpace.id,
        userId,
        answers: parsed.data.answers,
        idea: parsed.data.idea,
      });
      const slug = await app.spaceSlugs.issue(completed.project.id);
      app.telemetrySink.capture({
        distinctId: userId,
        event: "space_created",
        properties: completed.template ? { template: completed.template } : {},
      });
      return {
        status: "done",
        result: {
          projectId: completed.project.id,
          project: projectDto({ ...completed.project, slug }),
          template: completed.template,
          onboardedAt: completed.onboardedAt,
        },
      };
    },
    () => undefined,
  );

  event.res.status = 201;
  return serializeTransport(result);
});
