import { replyCommentInput } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentBody, commentRoute } from "../../../../../../lib/comment-route.js";
import { sharingId } from "../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope, authorName } = await commentRoute(event);
  const input = await commentBody(event, replyCommentInput);
  return comments.reply({ ...scope, target: sharingId(event, "commentId"), ...input, authorName });
});
