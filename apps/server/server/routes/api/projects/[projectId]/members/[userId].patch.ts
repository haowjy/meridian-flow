import { spaceInviteRoleSchema } from "@meridian/contracts/projects";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { sharingBody, sharingId, sharingScope } from "../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  const { role } = await sharingBody(event, z.object({ role: spaceInviteRoleSchema }));
  return sharing.setMemberRole(spaceId, actor, sharingId(event, "userId"), role);
});
