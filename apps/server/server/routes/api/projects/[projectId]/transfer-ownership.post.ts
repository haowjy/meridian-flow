import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { sharingBody, sharingScope } from "../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  const { userId } = await sharingBody(event, z.object({ userId: z.uuid() }));
  return sharing.transferOwnership(spaceId, actor, userId);
});
