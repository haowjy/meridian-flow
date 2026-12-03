import { defineEventHandler, setResponseStatus } from "nitro/h3";
import { authorTargetScope } from "../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  await outputs.author.revoke(scope);
  setResponseStatus(event, 204);
  return null;
});
