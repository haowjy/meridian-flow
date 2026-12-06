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
const view = {
  draftId: z.string().refine(isDraftId, "Invalid draft ID").optional(),
};
const holder = { path: text.optional(), documentId: uuid.optional() };
const point = z.object({ blockId: text, offset: z.number().int().nonnegative() });
const body = text.max(64 * 1024);

const commentList = z
  .object({
    ...view,
    ...holder,
    status: z.enum(["open", "resolved", "all"]).optional(),
  })
  .strict();
export const commentListQuery = z.union([
  commentList.required({ documentId: true }),
  commentList.required({ path: true }),
]);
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
  })
  .strict();
export const restoreCommentInput = z.object({ ...view, deleteId: text }).strict();
export const moveCommentsInput = z
  .object({
    ...view,
    commentIds: z.array(uuid).min(1).max(200),
    toDocumentId: uuid,
    fromDocumentId: uuid.optional(),
  })
  .strict();

export type CommentListInput = z.output<typeof commentListQuery>;
export type CommentStatus = z.output<typeof commentStatus>;
export type AddCommentInput = z.output<typeof addCommentInput>;
export type ReplyCommentInput = z.output<typeof replyCommentInput>;
export type SetCommentStatusInput = z.output<typeof setCommentStatusInput>;
export type CommentViewInput = z.output<typeof commentViewQuery>;
export type RestoreCommentInput = z.output<typeof restoreCommentInput>;
export type MoveCommentsInput = z.output<typeof moveCommentsInput>;
export type CommentRange = NonNullable<AddCommentInput["range"]>;

type CommentAuthor = { author: string; authorUserId?: string; authorThreadId?: string };

export type WritingCommentThread = CommentAuthor & {
  source: "writing";
  commentDocumentId: string;
  ownerDocumentId: string | null;
  path: string;
  status: CommentStatus;
  createdByViewer?: boolean;
  tags: string[];
  preview: string;
  replyCount: number;
  canDelete: boolean;
  created: string;
  body: string;
  replies: Array<CommentAuthor & { created: string; body: string }>;
  quote: string | null;
  prefix?: string;
  suffix?: string;
  quoteLength?: number;
  lineNumber?: number;
  lineText?: string;
};

export type PublishedComment = OutputCommentSummary & { source: "published"; output: string };
export type CommentListResult = { comments: Array<WritingCommentThread | PublishedComment> };
export type CommentReadResult = { comment: WritingCommentThread | PublishedComment };
export type WritingCommentResult = { comment: WritingCommentThread };

export type AddCommentResult = {
  kind: "created";
  comment: WritingCommentThread;
  passageNotFound: boolean;
};

export type RemoveCommentResult = {
  commentDocumentId: string;
  deleteId: string;
};

export type RestoreCommentResult = { commentDocumentId: string };

export type MoveCommentsResult = {
  moved: Array<{ commentDocumentId: string; fromDocumentId: string | null }>;
};
