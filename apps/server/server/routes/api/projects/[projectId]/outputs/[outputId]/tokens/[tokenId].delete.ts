import { defineEventHandler, setResponseStatus } from "nitro/h3";
import { authorTargetScope } from "../../../../../../../lib/output-route.js";
import { sharingId } from "../../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  await outputs.author.revokeToken(scope, sharingId(event, "tokenId"));
  setResponseStatus(event, 204);
  return null;
});
