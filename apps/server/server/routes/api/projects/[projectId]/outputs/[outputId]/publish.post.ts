import { defineEventHandler, setResponseStatus } from "nitro/h3";
import { authorTargetScope } from "../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  setResponseStatus(event, 201);
  return { snapshot: await outputs.author.publish(scope) };
});
