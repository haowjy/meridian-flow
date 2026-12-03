import { defineEventHandler } from "nitro/h3";
import { sharingScope } from "../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  return { members: await sharing.listMembers(spaceId, actor) };
});
