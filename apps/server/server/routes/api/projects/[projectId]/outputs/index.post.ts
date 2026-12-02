import { createOutputInput } from "@meridian/contracts/outputs";
import { defineEventHandler, setResponseStatus } from "nitro/h3";
import { authorOutputScope, outputBody } from "../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorOutputScope(event);
  setResponseStatus(event, 201);
  return { output: await outputs.author.create(scope, await outputBody(event, createOutputInput)) };
});
