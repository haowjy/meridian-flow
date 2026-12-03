import { defineEventHandler } from "nitro/h3";
import { authorTargetScope } from "../../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  return { comments: await outputs.comments.list(scope) };
});
