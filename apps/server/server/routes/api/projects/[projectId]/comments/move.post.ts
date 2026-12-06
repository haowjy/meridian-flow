import { moveCommentsInput } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentBody, commentRoute } from "../../../../../lib/comment-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope } = await commentRoute(event);
  const input = await commentBody(event, moveCommentsInput);
  return comments.move({ ...scope, ...input });
});
