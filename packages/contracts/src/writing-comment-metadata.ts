import { z } from "zod";
import { isUuid } from "./request-id.js";

const uuid = z.string().refine((id) => Boolean(isUuid(id)));
const writingComment = z.object({
  ownerDocumentId: uuid,
  creatorUserId: uuid.optional(),
  originalPassage: z.string().nullable().optional(),
});
const metadataShape = z.object({ writingComment });
export type WritingCommentMetadata = z.output<typeof writingComment>;

/** Binding lives on the document, including when it has no Live placement to index. */
export function writingCommentMetadata(metadata: unknown): WritingCommentMetadata | null {
  const result = metadataShape.safeParse(metadata);
  return result.success ? result.data.writingComment : null;
}
