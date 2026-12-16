import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireSpaceRole } from "../../../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../../../lib/auth-gate.js";
import { parseRequestId } from "../../../../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireSpaceRole({ projects: app.projectRepo }, projectId, user.userId, "read");
  const intakeId = parseRequestId(getRouterParam(event, "intakeId"));
  if (!intakeId) return serializeTransport({ state: "missing" as const });
  return serializeTransport(
    await app.uploadIntake.status({ projectId, intakeId, userId: user.userId }),
  );
});
