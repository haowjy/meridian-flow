import { defineEventHandler } from "nitro/h3";
import { authorOutputScope } from "../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorOutputScope(event);
  return { outputs: await outputs.author.list(scope) };
});
