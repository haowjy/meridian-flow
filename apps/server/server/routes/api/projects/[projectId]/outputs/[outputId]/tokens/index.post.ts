import { createOutputTokenInput } from "@meridian/contracts/outputs";
import { defineEventHandler, setHeader, setResponseStatus } from "nitro/h3";
import { authorTargetScope, outputBody } from "../../../../../../../lib/output-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  setHeader(event, "Cache-Control", "private, no-store");
  setResponseStatus(event, 201);
  const { token, summary } = await outputs.author.createToken(
    scope,
    await outputBody(event, createOutputTokenInput),
  );
  return { token, summary };
});
