import type { UploadIntakeResult } from "@meridian/contracts/protocol";
import { defineEventHandler, getQuery, readBody } from "nitro/h3";
import { resolveContextRoute } from "../_helpers.js";
import { uploadDestination, uploadErrorToHttp, uploadIntakeId } from "./_shared.js";

export default defineEventHandler(async (event): Promise<UploadIntakeResult> => {
  const route = await resolveContextRoute(event, "upload");
  const { app, userId, edit } = route;
  const body = await readBody<{ intakeId?: unknown }>(event);
  const intakeId = uploadIntakeId(body?.intakeId);
  const destination = uploadDestination(route, getQuery(event).chatId);
  const result = await edit([destination.container], () =>
    app.uploadIntake.finish({
      intakeId,
      actorUserId: userId,
      owner: destination.owner,
      ...("source" in destination ? { source: destination.source } : {}),
    }),
  );
  if (!result.ok) throw uploadErrorToHttp(result.error);
  return result.value;
});
