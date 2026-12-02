import { updateOutputCommentInput } from "@meridian/contracts/outputs";
import { defineEventHandler } from "nitro/h3";
import { authorTargetScope, outputBody } from "../../../../../../../lib/output-route.js";
import { sharingId } from "../../../../../../../lib/space-sharing-route.js";

export default defineEventHandler(async (event) => {
  const { outputs, scope } = await authorTargetScope(event);
  const { status } = await outputBody(event, updateOutputCommentInput);
  return { comment: await outputs.comments.update(scope, sharingId(event, "commentId"), status) };
});
