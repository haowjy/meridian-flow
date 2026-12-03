import { updateOutputInput } from "@meridian/contracts/outputs";
import { defineEventHandler } from "nitro/h3";
import { authorTargetScope, outputBody } from "../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  return { output: await outputs.author.update(scope, await outputBody(event, updateOutputInput)) };
});
