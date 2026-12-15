import { defineEventHandler } from "nitro/h3";
import { getApp } from "../../../lib/app.js";

export default defineEventHandler(async (event) => {
  const { flowMcp } = await getApp();
  return flowMcp.protectedResourceMetadataResponse(event.req);
});
