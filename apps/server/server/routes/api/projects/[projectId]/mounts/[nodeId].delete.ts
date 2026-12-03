import { defineEventHandler, getRouterParam, setResponseStatus } from "nitro/h3";
import { mountNotFound, mountScope } from "./_helpers.js";

export default defineEventHandler(async (event) => {
  const { mounts, scope } = await mountScope(event);
  if (!(await mounts.update(scope, getRouterParam(event, "nodeId") ?? "", { detach: true })))
    mountNotFound();
  setResponseStatus(event, 204);
});
