import { defineEventHandler } from "nitro/h3";
import { sharingId, sharingScope } from "../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  await sharing.revokeInvite(spaceId, actor, sharingId(event, "inviteId"));
  return null;
});
