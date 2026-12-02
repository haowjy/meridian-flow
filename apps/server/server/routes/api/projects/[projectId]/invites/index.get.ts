import { defineEventHandler } from "nitro/h3";
import { sharingScope } from "../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  return { invites: await sharing.listInvites(spaceId, actor) };
});
