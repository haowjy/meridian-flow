import { useMemo, useSyncExternalStore } from "react";
import type { ComposerDraftSnapshot } from "@/client/chat-submissions/composer-document";
import type { CommentScope } from "@/client/query/useComments";
import type { CapturedCommentSelection } from "./selection-range";

export type CommentDraft = ComposerDraftSnapshot;

export type NewCommentDraft = {
  selection: CapturedCommentSelection;
  draft: CommentDraft | null;
};

const drafts = new Map<string, CommentDraft>();
const newCommentSelections = new Map<string, CapturedCommentSelection>();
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

function sameDraft(current: CommentDraft | null, submitted: CommentDraft): boolean {
  return current !== null && current.revision === submitted.revision;
}

function useDraft(key: string): CommentDraft | null {
  return useSyncExternalStore(
    subscribe,
    () => drafts.get(key) ?? null,
    () => null,
  );
}

function setDraft(key: string, draft: CommentDraft | null): void {
  if ((drafts.get(key) ?? null) === draft) return;
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  emit();
}

function settleDraft(key: string, submitted: CommentDraft): boolean {
  if (!sameDraft(drafts.get(key) ?? null, submitted)) return false;
  drafts.delete(key);
  emit();
  return true;
}

export function commentDraftScopeKey({ projectId, documentId, draftId }: CommentScope): string {
  return `${projectId}:${documentId}:${draftId ?? "live"}`;
}

export function useNewCommentDraft(scope: CommentScope): NewCommentDraft | null {
  const scopeKey = commentDraftScopeKey(scope);
  const selection = useSyncExternalStore(
    subscribe,
    () => newCommentSelections.get(scopeKey) ?? null,
    () => null,
  );
  const draft = useDraft(`new:${scopeKey}`);
  return useMemo(() => (selection ? { selection, draft } : null), [selection, draft]);
}

export function setNewCommentDraft(scope: CommentScope, next: NewCommentDraft | null): void {
  const scopeKey = commentDraftScopeKey(scope);
  const key = `new:${scopeKey}`;
  if (next) {
    newCommentSelections.set(scopeKey, next.selection);
    if (next.draft) drafts.set(key, next.draft);
    else drafts.delete(key);
  } else {
    newCommentSelections.delete(scopeKey);
    drafts.delete(key);
  }
  emit();
}

export function updateNewCommentDraft(scope: CommentScope, draft: CommentDraft | null): void {
  const scopeKey = commentDraftScopeKey(scope);
  if (!newCommentSelections.has(scopeKey)) return;
  setDraft(`new:${scopeKey}`, draft);
}

export function settleNewCommentDraft(scope: CommentScope, submitted: CommentDraft): boolean {
  const scopeKey = commentDraftScopeKey(scope);
  const key = `new:${scopeKey}`;
  if (!newCommentSelections.has(scopeKey) || !sameDraft(drafts.get(key) ?? null, submitted)) {
    return false;
  }
  newCommentSelections.delete(scopeKey);
  drafts.delete(key);
  emit();
  return true;
}

export function useChapterCommentDraft(scope: CommentScope): CommentDraft | null {
  return useDraft(`chapter:${commentDraftScopeKey(scope)}`);
}

export function setChapterCommentDraft(scope: CommentScope, draft: CommentDraft | null): void {
  setDraft(`chapter:${commentDraftScopeKey(scope)}`, draft);
}

export function settleChapterCommentDraft(scope: CommentScope, submitted: CommentDraft): boolean {
  return settleDraft(`chapter:${commentDraftScopeKey(scope)}`, submitted);
}

export function useReplyDraft(commentId: string): CommentDraft | null {
  return useDraft(`reply:${commentId}`);
}

export function setReplyDraft(commentId: string, draft: CommentDraft | null): void {
  setDraft(`reply:${commentId}`, draft);
}

export function settleReplyDraft(commentId: string, submitted: CommentDraft): boolean {
  return settleDraft(`reply:${commentId}`, submitted);
}
