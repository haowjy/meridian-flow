import { threadVisibilitySchema } from "@meridian/contracts/threads";
import { defineEventHandler } from "nitro/h3";
import { z } from "zod";
import { sharingBody, sharingId, sharingScope } from "../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { sharing, actor, spaceId, wake } = await sharingScope(event);
  const { visibility } = await sharingBody(event, z.object({ visibility: threadVisibilitySchema }));
  const answer = await sharing.setThreadVisibility(
    spaceId,
    actor,
    sharingId(event, "threadId"),
    visibility,
  );
  if (answer.changed) await wake.publish({ type: "project-chats-hint", projectId: spaceId });
  return { threadId: answer.threadId, visibility: answer.visibility };
});
