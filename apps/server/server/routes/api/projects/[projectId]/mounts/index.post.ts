import { attachSpaceMountSchema } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody, setResponseStatus } from "nitro/h3";
import { mountNotFound, mountScope } from "./_helpers.js";

export default defineEventHandler(async (event) => {
  const { mounts, scope } = await mountScope(event);
  const body = attachSpaceMountSchema.safeParse(await readBody(event));
  if (!body.success)
    throw createError({
      statusCode: 400,
      message: "Expected a target Space and read or edit mode",
    });
  const mounted = await mounts.attach(scope, body.data);
  if (!mounted) mountNotFound();
  setResponseStatus(event, 201);
  return mounted;
});
