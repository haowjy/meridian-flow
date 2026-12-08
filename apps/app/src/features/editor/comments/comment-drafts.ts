import { useSyncExternalStore } from "react";
import type { ComposerDraftSnapshot } from "@/client/chat-submissions/composer-document";
import type { CommentScope } from "@/client/query/useComments";
import type { CapturedCommentSelection } from "./selection-range";

export type CommentDraft = ComposerDraftSnapshot;

export type NewCommentDraft = {
  selection: CapturedCommentSelection;
  draft: CommentDraft | null;
};

function sameDraft(current: CommentDraft | null, submitted: CommentDraft): boolean {
  return (
    current !== null &&
    current.revision === submitted.revision &&
    JSON.stringify(current.doc) === JSON.stringify(submitted.doc)
  );
}

const newCommentDrafts = new Map<string, NewCommentDraft>();
const chapterCommentDrafts = new Map<string, CommentDraft>();
const replyDrafts = new Map<string, CommentDraft>();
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

export function updateNewCommentDraft(scope: CommentScope, draft: CommentDraft | null): void {
  const key = commentDraftScopeKey(scope);
  const current = newCommentDrafts.get(key);
  if (!current || current.draft === draft) return;
  newCommentDrafts.set(key, { ...current, draft });
  emit();
}

export function settleNewCommentDraft(scope: CommentScope, submitted: CommentDraft): boolean {
  const key = commentDraftScopeKey(scope);
  const current = newCommentDrafts.get(key);
  if (!current || !sameDraft(current.draft, submitted)) return false;
  newCommentDrafts.delete(key);
  emit();
  return true;
}

export function useChapterCommentDraft(scope: CommentScope): CommentDraft | null {
  const key = commentDraftScopeKey(scope);
  return useSyncExternalStore(
    subscribe,
    () => chapterCommentDrafts.get(key) ?? null,
    () => null,
  );
}

export function setChapterCommentDraft(scope: CommentScope, draft: CommentDraft | null): void {
  const key = commentDraftScopeKey(scope);
  if (draft) chapterCommentDrafts.set(key, draft);
  else chapterCommentDrafts.delete(key);
  emit();
}

export function settleChapterCommentDraft(scope: CommentScope, submitted: CommentDraft): boolean {
  const key = commentDraftScopeKey(scope);
  if (!sameDraft(chapterCommentDrafts.get(key) ?? null, submitted)) return false;
  chapterCommentDrafts.delete(key);
  emit();
  return true;
}

export function useReplyDraft(commentId: string): CommentDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => replyDrafts.get(commentId) ?? null,
    () => null,
  );
}

export function setReplyDraft(commentId: string, draft: CommentDraft | null): void {
  if (draft) replyDrafts.set(commentId, draft);
  else replyDrafts.delete(commentId);
  emit();
}

export function settleReplyDraft(commentId: string, submitted: CommentDraft): boolean {
  if (!sameDraft(replyDrafts.get(commentId) ?? null, submitted)) return false;
  replyDrafts.delete(commentId);
  emit();
  return true;
}
