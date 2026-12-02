import { updateSpaceMountSchema } from "@meridian/contracts/protocol";
import {
  createError,
  defineEventHandler,
  getRouterParam,
  readBody,
  setResponseStatus,
} from "nitro/h3";
import { mountNotFound, mountScope } from "./_helpers.js";

export default defineEventHandler(async (event) => {
  const { mounts, scope } = await mountScope(event);
  const body = updateSpaceMountSchema.safeParse(await readBody(event));
  if (!body.success)
    throw createError({ statusCode: 400, message: "Expected a mode, alias, or restore" });
  if (!(await mounts.update(scope, getRouterParam(event, "nodeId") ?? "", body.data)))
    mountNotFound();
  setResponseStatus(event, 204);
});
