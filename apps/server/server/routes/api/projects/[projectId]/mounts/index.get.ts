import { defineEventHandler } from "nitro/h3";
import { mountScope } from "./_helpers.js";

export default defineEventHandler(async (event) => {
  const { mounts, scope } = await mountScope(event);
  return mounts.listForViewer(scope);
});
