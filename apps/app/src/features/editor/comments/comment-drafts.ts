import { useSyncExternalStore } from "react";
import type { CommentScope } from "@/client/query/useComments";
import type { CapturedCommentSelection } from "./selection-range";

export type NewCommentDraft = {
  selection: CapturedCommentSelection;
  body: string;
};

const newCommentDrafts = new Map<string, NewCommentDraft>();
const chapterCommentDrafts = new Map<string, string>();
const replyDrafts = new Map<string, string>();
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function commentDraftScopeKey({ projectId, documentId, draftId }: CommentScope): string {
  return `${projectId}:${documentId}:${draftId ?? "live"}`;
}

export function useNewCommentDraft(scope: CommentScope): NewCommentDraft | null {
  const key = commentDraftScopeKey(scope);
  return useSyncExternalStore(
    subscribe,
    () => newCommentDrafts.get(key) ?? null,
    () => null,
  );
}

export function setNewCommentDraft(scope: CommentScope, draft: NewCommentDraft | null): void {
  const key = commentDraftScopeKey(scope);
  if (draft) newCommentDrafts.set(key, draft);
  else newCommentDrafts.delete(key);
  emit();
}

export function updateNewCommentDraftBody(scope: CommentScope, body: string): void {
  const key = commentDraftScopeKey(scope);
  const current = newCommentDrafts.get(key);
  if (!current || current.body === body) return;
  newCommentDrafts.set(key, { ...current, body });
  emit();
}

export function useChapterCommentDraft(scope: CommentScope): string {
  const key = commentDraftScopeKey(scope);
  return useSyncExternalStore(
    subscribe,
    () => chapterCommentDrafts.get(key) ?? "",
    () => "",
  );
}

export function setChapterCommentDraft(scope: CommentScope, body: string): void {
  const key = commentDraftScopeKey(scope);
  if (body) chapterCommentDrafts.set(key, body);
  else chapterCommentDrafts.delete(key);
  emit();
}

export function useReplyDraft(commentId: string): string {
  return useSyncExternalStore(
    subscribe,
    () => replyDrafts.get(commentId) ?? "",
    () => "",
  );
}

export function setReplyDraft(commentId: string, body: string): void {
  if (body) replyDrafts.set(commentId, body);
  else replyDrafts.delete(commentId);
  emit();
}
