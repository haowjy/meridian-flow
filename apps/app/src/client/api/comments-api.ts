import type {
  AddCommentInput,
  AddCommentResult,
  CommentListInput,
  CommentListResult,
  CommentReadInput,
  CommentReadResult,
  CommentViewInput,
  RemoveCommentResult,
  ReplyCommentInput,
  RestoreCommentInput,
  RestoreCommentResult,
  SetCommentStatusInput,
  WritingCommentItem,
  WritingCommentResult,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import { deleteJson, getJson, patchJson, postJson } from "./http-client";

type RequestOptions = {
  signal?: AbortSignal;
};

function commentsBase(projectId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/comments`;
}

function commentUrl(projectId: string, commentId: string): string {
  return `${commentsBase(projectId)}/${encodeURIComponent(commentId)}`;
}

function withQuery(url: string, params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, value);
  }
  const qs = search.toString();
  return qs ? `${url}?${qs}` : url;
}

export async function listWritingComments(
  projectId: string,
  query: Omit<CommentListInput, "source">,
  options?: RequestOptions,
): Promise<WritingCommentItem[]> {
  const url = withQuery(commentsBase(projectId), {
    documentId: query.documentId,
    path: query.path,
    status: query.status,
    source: "writing",
    draftWorkId: query.draftWorkId,
    draftId: query.draftId,
  });
  const response = await getJson<CommentListResult>(url, { signal: options?.signal });
  return response.comments.filter((item): item is WritingCommentItem => item.source === "writing");
}

export async function readWritingComment(
  projectId: string,
  commentId: string,
  query: Omit<CommentReadInput, "source"> = {},
  options?: RequestOptions,
): Promise<WritingCommentThread> {
  const url = withQuery(commentUrl(projectId, commentId), {
    source: "writing",
    draftWorkId: query.draftWorkId,
    draftId: query.draftId,
  });
  const response = await getJson<CommentReadResult>(url, { signal: options?.signal });
  if (response.comment.source !== "writing") {
    throw new Error("Expected writing comment thread");
  }
  return response.comment;
}

export async function addWritingComment(
  projectId: string,
  input: AddCommentInput,
  options?: RequestOptions,
): Promise<AddCommentResult> {
  return postJson<AddCommentResult>(commentsBase(projectId), input, { signal: options?.signal });
}

export async function replyWritingComment(
  projectId: string,
  commentId: string,
  input: ReplyCommentInput,
  options?: RequestOptions,
): Promise<WritingCommentThread> {
  const response = await postJson<WritingCommentResult>(
    `${commentUrl(projectId, commentId)}/replies`,
    input,
    { signal: options?.signal },
  );
  return response.comment;
}

export async function setWritingCommentStatus(
  projectId: string,
  commentId: string,
  input: Omit<SetCommentStatusInput, "source">,
  options?: RequestOptions,
): Promise<WritingCommentThread> {
  const response = await patchJson<WritingCommentResult>(
    commentUrl(projectId, commentId),
    { ...input, source: "writing" },
    { signal: options?.signal },
  );
  return response.comment;
}

export async function deleteWritingComment(
  projectId: string,
  commentId: string,
  query: CommentViewInput = {},
  options?: RequestOptions,
): Promise<RemoveCommentResult> {
  const url = withQuery(commentUrl(projectId, commentId), {
    draftWorkId: query.draftWorkId,
    draftId: query.draftId,
  });
  return deleteJson<RemoveCommentResult>(url, { signal: options?.signal });
}

export async function restoreWritingComment(
  projectId: string,
  commentId: string,
  input: RestoreCommentInput,
  options?: RequestOptions,
): Promise<RestoreCommentResult> {
  return postJson<RestoreCommentResult>(`${commentUrl(projectId, commentId)}/restore`, input, {
    signal: options?.signal,
  });
}
