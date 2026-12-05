import { z } from "zod";
import { isUuid } from "./request-id.js";

const uuid = z.string().refine((id) => Boolean(isUuid(id)));
const writingComment = z.object({
  creatorUserId: uuid.optional(),
  originalPassage: z.string().optional(),
});
const metadataShape = z.object({ writingComment });
export type WritingCommentMetadata = z.output<typeof writingComment>;

export function writingCommentMetadata(metadata: unknown): WritingCommentMetadata | null {
  const result = metadataShape.safeParse(metadata);
  return result.success ? result.data.writingComment : null;
}
