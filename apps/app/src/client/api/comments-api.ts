import type {
  AddCommentInput,
  AddCommentResult,
  CommentListInput,
  CommentListResult,
  CommentViewInput,
  MoveCommentsInput,
  MoveCommentsResult,
  RemoveCommentResult,
  ReplyCommentInput,
  RestoreCommentInput,
  RestoreCommentResult,
  SetCommentStatusInput,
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
  query: CommentListInput,
  options?: RequestOptions,
): Promise<WritingCommentThread[]> {
  const url = withQuery(commentsBase(projectId), {
    documentId: query.documentId,
    path: query.path,
    status: query.status,
    draftId: query.draftId,
  });
  const response = await getJson<CommentListResult>(url, { signal: options?.signal });
  return response.comments.filter(
    (item): item is WritingCommentThread => item.source === "writing",
  );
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
  input: SetCommentStatusInput,
  options?: RequestOptions,
): Promise<WritingCommentThread> {
  const response = await patchJson<WritingCommentResult>(commentUrl(projectId, commentId), input, {
    signal: options?.signal,
  });
  return response.comment;
}

export async function deleteWritingComment(
  projectId: string,
  commentId: string,
  query: CommentViewInput = {},
  options?: RequestOptions,
): Promise<RemoveCommentResult> {
  const url = withQuery(commentUrl(projectId, commentId), {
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

export async function moveWritingComments(
  projectId: string,
  input: MoveCommentsInput,
  options?: RequestOptions,
): Promise<MoveCommentsResult> {
  return postJson<MoveCommentsResult>(`${commentsBase(projectId)}/move`, input, {
    signal: options?.signal,
  });
}
