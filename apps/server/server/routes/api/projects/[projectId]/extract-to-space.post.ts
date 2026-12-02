import { extractToSpaceRequestSchema } from "@meridian/contracts/protocol";
import {
  createError,
  defineEventHandler,
  getRouterParam,
  readBody,
  setResponseStatus,
} from "nitro/h3";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { contextErrorToHttp } from "../../../../lib/context-error-http.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const body = extractToSpaceRequestSchema.safeParse(await readBody(event));
  if (!body.success)
    throw createError({ statusCode: 400, message: "Expected a source folder and a Space title" });
  const result = await app.extractToSpace(
    { spaceId: getRouterParam(event, "projectId") ?? "", userId: user.userId },
    body.data,
  );
  if (!result.ok) return contextErrorToHttp(result.error);
  setResponseStatus(event, 201);
  return result.value;
});
