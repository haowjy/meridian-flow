import { t } from "@lingui/core/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useMemo } from "react";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import {
  type CommentScope,
  useDeleteComment,
  useReplyComment,
  useSetCommentStatus,
} from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { CommentCard } from "@/components/comments/CommentCard";

type CommentThreadCardProps = {
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  item: WritingCommentThread;
  canComment: boolean;
  active?: boolean;
  showQuote?: boolean;
  onSelect?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  className?: string;
};

type ResolvedAuthor = {
  name: string;
  isAi: boolean;
};

function useResolveCommentAuthor(projectId: string) {
  const { user } = useAuth();
  const { agents } = useAgentCatalog(Boolean(projectId), projectId || undefined);

  const accountName = useMemo(() => {
    const fullName = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
    return fullName || user?.email?.trim() || null;
  }, [user?.email, user?.firstName, user?.lastName]);

  const agentNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents ?? []) {
      map.set(agent.slug, agent.name);
    }
    return map;
  }, [agents]);

  return (rawAuthor: string): ResolvedAuthor => {
    const trimmed = rawAuthor.trim();
    // Server writes "Writer" when the signed-in account has no name; check before agent slugs
    // so it cannot collide with a lowercase "writer" agent slug.
    if (trimmed === "Writer") {
      return { name: accountName ?? rawAuthor, isAi: false };
    }
    const agentName = agentNameBySlug.get(trimmed);
    if (agentName) return { name: agentName, isAi: true };
    if (trimmed === "Agent") return { name: trimmed, isAi: true };
    return { name: rawAuthor, isAi: false };
  };
}

export function CommentThreadCard({
  scope,
  onDeleted,
  item,
  canComment,
  active = false,
  showQuote = false,
  onSelect,
  onMouseEnter,
  onMouseLeave,
  className,
}: CommentThreadCardProps) {
  const replyMutation = useReplyComment(scope);
  const statusMutation = useSetCommentStatus(scope);
  const deleteMutation = useDeleteComment(scope);
  const resolveAuthor = useResolveCommentAuthor(scope.projectId);

  const handleReply = async (body: string) => {
    try {
      await replyMutation.mutateAsync({ commentId: item.commentDocumentId, body });
    } catch (error) {
      notifyFailure({
        key: `comment-reply:${item.commentDocumentId}`,
        title: t`Couldn't reply`,
        detail: error,
      });
      throw error;
    }
  };

  const handleToggleStatus = () => {
    const nextStatus = item.status === "open" ? "resolved" : "open";
    void statusMutation
      .mutateAsync({ commentId: item.commentDocumentId, status: nextStatus })
      .catch((error) => {
        notifyFailure({
          key: `comment-status:${item.commentDocumentId}`,
          title: t`Couldn't update`,
          detail: error,
        });
      });
  };

  const handleDelete = () => {
    void deleteMutation
      .mutateAsync(item.commentDocumentId)
      .then((result) => {
        onDeleted(result);
      })
      .catch((error) => {
        notifyFailure({
          key: `comment-delete:${item.commentDocumentId}`,
          title: t`Couldn't delete`,
          detail: error,
        });
      });
  };

  const rootAuthor = resolveAuthor(item.author);
  const replies = item.replies.map((reply, index) => {
    const resolved = resolveAuthor(reply.author);
    return {
      id: `${item.commentDocumentId}-r-${index}`,
      author: resolved.name,
      authorIsAi: resolved.isAi,
      createdAt: reply.created,
      body: reply.body,
    };
  });

  return (
    <CommentCard
      author={rootAuthor.name}
      authorIsAi={rootAuthor.isAi}
      createdAt={item.created}
      status={item.status}
      quote={showQuote ? item.quote : null}
      body={item.body}
      replies={replies}
      active={active}
      compact
      isPending={statusMutation.isPending || deleteMutation.isPending}
      onReply={canComment ? handleReply : undefined}
      onToggleStatus={canComment ? handleToggleStatus : undefined}
      onDelete={canComment && item.canDelete ? handleDelete : undefined}
      onClick={onSelect ? () => onSelect() : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={className}
    />
  );
}
