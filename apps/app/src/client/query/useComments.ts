import type {
  AddCommentInput,
  CommentStatus,
  WritingCommentItem,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  addWritingComment,
  deleteWritingComment,
  listWritingComments,
  readWritingComment,
  replyWritingComment,
  restoreWritingComment,
  setWritingCommentStatus,
} from "@/client/api/comments-api";
import { projectQueryKeys } from "./project-query-keys";

const EMPTY_COMMENTS: readonly WritingCommentItem[] = [];

type CommentScope = {
  projectId: string | null;
  documentId: string;
  draftId?: string | null;
  draftWorkId?: string | null;
};

function viewOf(scope: Pick<CommentScope, "draftId" | "draftWorkId">) {
  return {
    ...(scope.draftId ? { draftId: scope.draftId } : {}),
    ...(scope.draftWorkId ? { draftWorkId: scope.draftWorkId } : {}),
  };
}

export function useDocumentComments(scope: CommentScope, options?: { enabled?: boolean }) {
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;
  const query = useQuery({
    queryKey: projectQueryKeys.documentComments(projectId ?? "", documentId, draftId),
    queryFn: ({ signal }) =>
      listWritingComments(
        projectId ?? "",
        { documentId, status: "all", ...viewOf({ draftId, draftWorkId }) },
        { signal },
      ),
    enabled: Boolean(projectId && documentId) && (options?.enabled ?? true),
    staleTime: 10_000,
  });

  return {
    comments: query.data ?? EMPTY_COMMENTS,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useCommentThread(
  scope: Pick<CommentScope, "projectId" | "draftId" | "draftWorkId"> & {
    commentId: string | null;
  },
  options?: { enabled?: boolean },
) {
  const { projectId, commentId, draftId = null, draftWorkId = null } = scope;
  const query = useQuery({
    queryKey: projectQueryKeys.commentThread(projectId ?? "", commentId ?? "", draftId),
    queryFn: ({ signal }) =>
      readWritingComment(projectId ?? "", commentId ?? "", viewOf({ draftId, draftWorkId }), {
        signal,
      }),
    enabled: Boolean(projectId && commentId) && (options?.enabled ?? true),
    staleTime: 10_000,
  });

  return {
    thread: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useAddComment(scope: CommentScope) {
  const queryClient = useQueryClient();
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;

  return useMutation({
    mutationFn: (input: Omit<AddCommentInput, "documentId" | "draftId" | "draftWorkId">) =>
      addWritingComment(projectId ?? "", {
        ...input,
        documentId,
        ...viewOf({ draftId, draftWorkId }),
      }),
    onSuccess: (result) => {
      if (!projectId) return;
      if (result.kind === "created") {
        const created = result.comment;
        queryClient.setQueryData<WritingCommentThread>(
          projectQueryKeys.commentThread(projectId, created.commentDocumentId, draftId),
          created,
        );
        queryClient.setQueryData<WritingCommentItem[]>(
          projectQueryKeys.documentComments(projectId, documentId, draftId),
          (prev) => {
            const list = prev ?? [];
            if (list.some((item) => item.commentDocumentId === created.commentDocumentId))
              return list;
            return [...list, created];
          },
        );
      }
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.documentComments(projectId, documentId, draftId),
      });
    },
  });
}

export function useReplyComment(scope: CommentScope) {
  const queryClient = useQueryClient();
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;

  return useMutation({
    mutationFn: ({ commentId, body }: { commentId: string; body: string }) =>
      replyWritingComment(projectId ?? "", commentId, {
        body,
        ...viewOf({ draftId, draftWorkId }),
      }),
    onSuccess: (updated) => {
      if (!projectId) return;
      queryClient.setQueryData<WritingCommentThread>(
        projectQueryKeys.commentThread(projectId, updated.commentDocumentId, draftId),
        updated,
      );
      queryClient.setQueryData<WritingCommentItem[]>(
        projectQueryKeys.documentComments(projectId, documentId, draftId),
        (prev) =>
          prev?.map((item) =>
            item.commentDocumentId === updated.commentDocumentId ? updated : item,
          ),
      );
    },
  });
}

export function useSetCommentStatus(scope: CommentScope) {
  const queryClient = useQueryClient();
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;

  return useMutation({
    mutationFn: ({ commentId, status }: { commentId: string; status: CommentStatus }) =>
      setWritingCommentStatus(projectId ?? "", commentId, {
        status,
        ...viewOf({ draftId, draftWorkId }),
      }),
    onMutate: async ({ commentId, status }) => {
      if (!projectId) return undefined;
      const listKey = projectQueryKeys.documentComments(projectId, documentId, draftId);
      const threadKey = projectQueryKeys.commentThread(projectId, commentId, draftId);
      await queryClient.cancelQueries({ queryKey: listKey });
      const prevList = queryClient.getQueryData<WritingCommentItem[]>(listKey);
      const prevThread = queryClient.getQueryData<WritingCommentThread>(threadKey);
      if (prevList) {
        queryClient.setQueryData<WritingCommentItem[]>(
          listKey,
          prevList.map((item) =>
            item.commentDocumentId === commentId ? { ...item, status } : item,
          ),
        );
      }
      if (prevThread) {
        queryClient.setQueryData<WritingCommentThread>(threadKey, { ...prevThread, status });
      }
      return { prevList, prevThread, listKey, threadKey };
    },
    onError: (_error, _variables, context) => {
      if (!context) return;
      if (context.prevList) queryClient.setQueryData(context.listKey, context.prevList);
      if (context.prevThread) queryClient.setQueryData(context.threadKey, context.prevThread);
    },
    onSuccess: (updated) => {
      if (!projectId) return;
      queryClient.setQueryData<WritingCommentThread>(
        projectQueryKeys.commentThread(projectId, updated.commentDocumentId, draftId),
        updated,
      );
      queryClient.setQueryData<WritingCommentItem[]>(
        projectQueryKeys.documentComments(projectId, documentId, draftId),
        (prev) =>
          prev?.map((item) =>
            item.commentDocumentId === updated.commentDocumentId ? updated : item,
          ),
      );
    },
  });
}

export function useDeleteComment(scope: CommentScope) {
  const queryClient = useQueryClient();
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;

  return useMutation({
    mutationFn: (commentId: string) =>
      deleteWritingComment(projectId ?? "", commentId, viewOf({ draftId, draftWorkId })),
    onSuccess: (result) => {
      if (!projectId) return;
      queryClient.setQueryData<WritingCommentItem[]>(
        projectQueryKeys.documentComments(projectId, documentId, draftId),
        (prev) => prev?.filter((item) => item.commentDocumentId !== result.commentDocumentId),
      );
      queryClient.removeQueries({
        queryKey: projectQueryKeys.commentThread(projectId, result.commentDocumentId, draftId),
      });
    },
  });
}

export function useRestoreComment(scope: CommentScope) {
  const queryClient = useQueryClient();
  const { projectId, documentId, draftId = null, draftWorkId = null } = scope;

  return useMutation({
    mutationFn: ({ commentId, deleteId }: { commentId: string; deleteId: string }) =>
      restoreWritingComment(projectId ?? "", commentId, {
        deleteId,
        ...viewOf({ draftId, draftWorkId }),
      }),
    onSuccess: () => {
      if (!projectId) return;
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.documentComments(projectId, documentId, draftId),
      });
    },
  });
}
