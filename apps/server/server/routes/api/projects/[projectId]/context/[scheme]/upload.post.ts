import type { StartUploadInput, UploadStart } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getQuery, readBody, setResponseStatus } from "nitro/h3";
import { resolveContextRoute } from "./_helpers.js";
import { uploadDestination, uploadErrorToHttp, uploadIntakeId } from "./upload/_shared.js";

export default defineEventHandler(async (event): Promise<UploadStart> => {
  const route = await resolveContextRoute(event, "upload");
  const { app, userId, edit } = route;
  const body = (await readBody<Partial<StartUploadInput>>(event)) ?? {};
  const { filename, sizeBytes, mimeType } = body;
  const intakeId = uploadIntakeId(body.intakeId);
  if (typeof filename !== "string" || !filename)
    throw createError({ statusCode: 400, message: "filename is required" });
  const destination = uploadDestination(route, getQuery(event).chatId);
  if (typeof sizeBytes !== "number" || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0)
    throw createError({ statusCode: 400, message: "sizeBytes must be a whole number of bytes" });
  const operation = () =>
    app.uploadIntake.start({
      intakeId,
      actorUserId: userId,
      owner: destination.owner,
      ...("source" in destination ? { source: destination.source } : {}),
      filename,
      sizeBytes,
      mimeType: typeof mimeType === "string" ? mimeType : "",
    });
  const result = await ("container" in destination && destination.container
    ? edit([destination.container], operation)
    : operation());
  if (!result.ok) throw uploadErrorToHttp(result.error);
  setResponseStatus(event, 201);
  return result.value;
});
