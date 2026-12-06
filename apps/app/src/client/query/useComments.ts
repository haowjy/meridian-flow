import type {
  AddCommentInput,
  CommentStatus,
  MoveCommentsInput,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addWritingComment,
  deleteWritingComment,
  listWritingComments,
  moveWritingComments,
  replyWritingComment,
  restoreWritingComment,
  setWritingCommentStatus,
} from "@/client/api/comments-api";
import { projectQueryKeys } from "./project-query-keys";

const EMPTY_COMMENTS: readonly WritingCommentThread[] = [];

export type CommentScope = {
  projectId: string;
  documentId: string;
  draftId: string | null;
};

function listKey({ projectId, documentId, draftId }: CommentScope) {
  return projectQueryKeys.documentComments(projectId, documentId, draftId);
}

function viewOf({ draftId }: CommentScope) {
  return draftId ? { draftId } : {};
}

function deleteKey(scope: CommentScope) {
  return [...listKey(scope), "delete"];
}

export function useDocumentComments(scope: CommentScope, enabled: boolean) {
  const { projectId, documentId } = scope;
  const { data } = useQuery({
    queryKey: listKey(scope),
    queryFn: ({ signal }) =>
      listWritingComments(projectId, { documentId, ...viewOf(scope) }, { signal }),
    enabled,
    staleTime: 10_000,
  });
  const pendingDeletes = useMutationState({
    filters: { mutationKey: deleteKey(scope), exact: true, status: "pending" },
    select: (mutation) => mutation.state.variables,
  });
  const comments = data ?? EMPTY_COMMENTS;
  return pendingDeletes.length
    ? comments.filter(({ commentDocumentId }) => !pendingDeletes.includes(commentDocumentId))
    : comments;
}

export function useAddComment(scope: CommentScope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: Omit<AddCommentInput, "documentId" | "draftId">) =>
      addWritingComment(scope.projectId, {
        ...input,
        documentId: scope.documentId,
        ...viewOf(scope),
      }),
    onSuccess: ({ comment: created }) => {
      queryClient.setQueryData<WritingCommentThread[]>(listKey(scope), (prev = []) =>
        prev.some((item) => item.commentDocumentId === created.commentDocumentId)
          ? prev
          : [...prev, created],
      );
      void queryClient.invalidateQueries({ queryKey: listKey(scope) });
    },
  });
}

export function useReplyComment(scope: CommentScope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) =>
      replyWritingComment(scope.projectId, commentId, { body, ...viewOf(scope) }),
    onSuccess: (updated) => {
      queryClient.setQueryData<WritingCommentThread[]>(listKey(scope), (prev) =>
        prev?.map((item) =>
          item.commentDocumentId === updated.commentDocumentId ? updated : item,
        ),
      );
    },
  });
}

export function useSetCommentStatus(scope: CommentScope) {
  const queryClient = useQueryClient();
  const key = listKey(scope);

  return useMutation({
    mutationFn: ({ commentId, status }: { commentId: string; status: CommentStatus }) =>
      setWritingCommentStatus(scope.projectId, commentId, { status, ...viewOf(scope) }),
    onMutate: async ({ commentId, status }) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient
        .getQueryData<WritingCommentThread[]>(key)
        ?.find((item) => item.commentDocumentId === commentId)?.status;
      queryClient.setQueryData<WritingCommentThread[]>(key, (prev) =>
        prev?.map((item) => (item.commentDocumentId === commentId ? { ...item, status } : item)),
      );
      return previous;
    },
    onError: (_error, { commentId }, status) => {
      if (!status) return;
      queryClient.setQueryData<WritingCommentThread[]>(key, (prev) =>
        prev?.map((item) => (item.commentDocumentId === commentId ? { ...item, status } : item)),
      );
    },
    onSuccess: (updated) => {
      queryClient.setQueryData<WritingCommentThread[]>(key, (prev) =>
        prev?.map((item) =>
          item.commentDocumentId === updated.commentDocumentId ? updated : item,
        ),
      );
    },
  });
}

export function useDeleteComment(scope: CommentScope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: deleteKey(scope),
    mutationFn: (commentId: string) =>
      deleteWritingComment(scope.projectId, commentId, viewOf(scope)),
    onMutate: async () => {
      await queryClient.cancelQueries({ queryKey: listKey(scope) });
    },
    onSuccess: ({ commentDocumentId }) => {
      queryClient.setQueryData<WritingCommentThread[]>(listKey(scope), (prev) =>
        prev?.filter((item) => item.commentDocumentId !== commentDocumentId),
      );
    },
  });
}

export function useRestoreComment(scope: CommentScope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({
      commentDocumentId,
      deleteId,
    }: {
      commentDocumentId: string;
      deleteId: string;
    }) =>
      restoreWritingComment(scope.projectId, commentDocumentId, {
        deleteId,
        ...viewOf(scope),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: listKey(scope) }),
  });
}

export function useMoveComments(scope: CommentScope) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: Omit<MoveCommentsInput, "draftId">) =>
      moveWritingComments(scope.projectId, {
        ...input,
        ...viewOf(scope),
      }),
    onSuccess: (result, variables) => {
      const affected = new Set<string>([variables.toDocumentId]);
      if (variables.fromDocumentId) affected.add(variables.fromDocumentId);
      for (const item of result.moved) {
        if (item.fromDocumentId) affected.add(item.fromDocumentId);
      }
      for (const documentId of affected) {
        void queryClient.invalidateQueries({
          queryKey: listKey({ ...scope, documentId }),
        });
      }
    },
  });
}
