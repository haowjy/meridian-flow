import { updatePersonalMountSchema } from "@meridian/contracts/protocol";
import { createError, defineEventHandler, readBody, setResponseStatus } from "nitro/h3";
import { mountNotFound, mountScope } from "./_helpers.js";

export default defineEventHandler(async (event) => {
  const { mounts, scope } = await mountScope(event, "read");
  const body = updatePersonalMountSchema.safeParse(await readBody(event));
  if (!body.success) throw createError({ statusCode: 400, message: "Expected detached boolean" });
  if (!(await mounts.setPersonalDetached(scope, body.data.detached))) mountNotFound();
  setResponseStatus(event, 204);
});
