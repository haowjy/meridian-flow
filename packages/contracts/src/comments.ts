import { z } from "zod";
import { isDraftId } from "./ids.js";
import type { OutputCommentSummary } from "./outputs/index.js";
import { isUuid } from "./request-id.js";

const uuid = z
  .string()
  .refine((id) => Boolean(isUuid(id)), "Invalid ID")
  .transform((id) => id.toLowerCase());
const text = z.string().trim().min(1);
export const commentStatus = z.enum(["open", "resolved"]);
export const commentSource = z.enum(["writing", "published", "all"]);
const view = {
  draftWorkId: uuid.optional(),
  draftId: z.string().refine(isDraftId, "Invalid draft ID").optional(),
};
const holder = { path: text.optional(), documentId: uuid.optional() };
const point = z.object({ blockId: text, offset: z.number().int().nonnegative() });
const body = text.max(64 * 1024);

export const commentListQuery = z
  .object({
    ...view,
    ...holder,
    status: z.enum(["open", "resolved", "all"]).optional(),
    source: commentSource.optional(),
    output: text.optional(),
  })
  .strict();
export const commentReadQuery = z.object({ ...view, source: commentSource.optional() }).strict();
export const commentViewQuery = z.object(view).strict();
export const addCommentInput = z
  .object({
    ...view,
    ...holder,
    body,
    tags: z.array(text.max(128)).max(50).optional(),
    passage: z
      .string()
      .max(64 * 1024)
      .optional(),
    range: z.object({ from: point, to: point }).optional(),
  })
  .strict()
  .refine((input) => input.path !== undefined || input.documentId !== undefined, "Pick a document");
export const replyCommentInput = z.object({ ...view, body }).strict();
export const setCommentStatusInput = z
  .object({
    ...view,
    status: commentStatus,
    source: commentSource.optional(),
  })
  .strict();
export const restoreCommentInput = z.object({ ...view, deleteId: text }).strict();

export type CommentListInput = z.output<typeof commentListQuery>;
export type CommentReadInput = z.output<typeof commentReadQuery>;
export type CommentStatus = z.output<typeof commentStatus>;
export type CommentSource = z.output<typeof commentSource>;
export type AddCommentInput = z.output<typeof addCommentInput>;
export type ReplyCommentInput = z.output<typeof replyCommentInput>;
export type SetCommentStatusInput = z.output<typeof setCommentStatusInput>;
export type CommentViewInput = z.output<typeof commentViewQuery>;
export type RestoreCommentInput = z.output<typeof restoreCommentInput>;
export type CommentRange = NonNullable<AddCommentInput["range"]>;

export type CommentAttachment = "anchored" | "passage-deleted" | "unanchored" | "doc-level";
export type CommentLinkSpan = { blockId: string; from: number; to: number };

export type WritingCommentItem = {
  source: "writing";
  commentDocumentId: string;
  ownerDocumentId: string | null;
  path: string;
  status: CommentStatus;
  author: string;
  tags: string[];
  preview: string;
  replyCount: number;
  attachment: CommentAttachment;
  canDelete: boolean;
};

export type WritingCommentThread = WritingCommentItem & {
  created: string;
  about?: string;
  body: string;
  replies: Array<{ author: string; created: string; body: string }>;
  passage: string | null;
};

export type PublishedComment = OutputCommentSummary & { source: "published"; output: string };
export type CommentListResult = { comments: Array<WritingCommentItem | PublishedComment> };
export type CommentReadResult = { comment: WritingCommentThread | PublishedComment };
export type WritingCommentResult = { comment: WritingCommentThread };

export type AddCommentResult =
  | { kind: "created"; comment: WritingCommentThread }
  | { kind: "overlap"; commentDocumentId: string };

export type RemoveCommentResult = {
  commentDocumentId: string;
  deleteId: string;
  unwrapped: CommentLinkSpan[];
};

export type RestoreCommentResult = { commentDocumentId: string; restored: CommentLinkSpan[] };
