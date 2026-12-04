import { addCommentInput } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentBody, commentRoute } from "../../../../../lib/comment-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope, authorName } = await commentRoute(event);
  const input = await commentBody(event, addCommentInput);
  return comments.add({ ...scope, ...input, authorName });
});
