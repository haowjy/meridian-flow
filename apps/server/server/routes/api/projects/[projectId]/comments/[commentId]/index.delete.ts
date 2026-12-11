import { commentViewQuery } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentQuery, commentRoute } from "../../../../../../lib/comment-route.js";
import { sharingId } from "../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope } = await commentRoute(event);
  const input = commentQuery(event, commentViewQuery);
  return comments.remove({ ...scope, target: sharingId(event, "commentId"), ...input });
});
