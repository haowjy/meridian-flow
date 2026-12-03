import { spaceInviteRoleSchema } from "@meridian/contracts/projects";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { sharingBody, sharingScope } from "../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId } = await sharingScope(event);
  const body = await sharingBody(
    event,
    z.object({
      role: spaceInviteRoleSchema,
      invitedEmail: z.email().max(254).nullish(),
      expiresAt: z.iso.datetime().nullish(),
    }),
  );
  return sharing.createInvite(spaceId, actor, {
    ...body,
    expiresAt: body.expiresAt ? new Date(body.expiresAt) : null,
  });
});
