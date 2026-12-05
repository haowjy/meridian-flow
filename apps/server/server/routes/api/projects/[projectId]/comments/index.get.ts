import { commentListQuery } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentQuery, commentRoute } from "../../../../../lib/comment-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope } = await commentRoute(event);
  const input = commentQuery(event, commentListQuery);
  return comments.list({ ...scope, ...input });
});
