import { commentListQuery } from "@meridian/contracts/comments";
import { defineEventHandler } from "nitro/h3";
import { commentQuery, commentRoute } from "../../../../../lib/comment-route.js";

export default defineEventHandler(async (event) => {
  const { comments, scope } = await commentRoute(event);
  const input = commentQuery(
    event,
    commentListQuery.refine((query) => query.documentId !== undefined || query.path !== undefined, {
      message: "Pick a document",
    }),
  );
  return comments.list({ ...scope, ...input });
});
