import { serializeTransport } from "@meridian/contracts/protocol";
import { defineEventHandler, getRouterParam } from "nitro/h3";
import { requireProjectOwner } from "../../../../../../../domains/projects/index.js";
import { requireAppUser } from "../../../../../../../lib/auth-gate.js";
import { parseRequestId } from "../../../../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const projectId = getRouterParam(event, "projectId") ?? "";
  await requireProjectOwner({ projects: app.projectRepo }, projectId, user.userId);
  const intakeId = parseRequestId(getRouterParam(event, "intakeId"));
  if (!intakeId) return serializeTransport({ state: "missing" as const });
  return serializeTransport(await app.uploadIntake.status({ projectId, intakeId }));
});
