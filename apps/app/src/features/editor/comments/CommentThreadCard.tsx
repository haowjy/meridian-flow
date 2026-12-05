import { t } from "@lingui/core/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import {
  type CommentScope,
  useDeleteComment,
  useReplyComment,
  useSetCommentStatus,
} from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { CommentCard, type CommentCardLayout } from "@/components/comments/CommentCard";
import { initialsFromName } from "@/features/account/initials";

type CommentThreadCardProps = {
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  item: WritingCommentThread;
  canComment: boolean;
  active?: boolean;
  showQuote?: boolean;
  layout?: CommentCardLayout;
  openReplySignal?: number;
  onSelect?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  className?: string;
};

type ResolvedAuthor = {
  name: string;
  isAi: boolean;
  initials?: string;
};

function useResolveCommentAuthor(projectId: string) {
  const { user } = useAuth();
  const { agents } = useAgentCatalog(Boolean(projectId), projectId || undefined);

  const accountId = useAccountId();

  const agentNameBySlug = useMemo(() => {
    const map = new Map<string, string>();
    for (const agent of agents ?? []) {
      map.set(agent.slug, agent.name);
    }
    return map;
  }, [agents]);

  return (
    { author, authorUserId }: { author: string; authorUserId?: string },
    createdByViewer = false,
  ): ResolvedAuthor => {
    const name = author.trim();
    if (!authorUserId) {
      const agentName = agentNameBySlug.get(name);
      if (agentName) return { name: agentName, isAi: true };
      if (name === "Agent") return { name, isAi: true };
    }
    const isOwn = authorUserId
      ? authorUserId === accountId
      : createdByViewer || name === user?.id || name === accountId;
    const displayName = name && name !== "Writer" && !/^user_[0-9A-Z]{26}$/i.test(name);
    if (isOwn) {
      return {
        name: t`You`,
        isAi: false,
        initials: initialsFromName(user?.firstName, user?.lastName, user?.email),
      };
    }
    return { name: displayName ? name : t`Writer`, isAi: false };
  };
}

export function CommentThreadCard({
  scope,
  onDeleted,
  item,
  canComment,
  active = false,
  showQuote = false,
  layout = "margin",
  openReplySignal,
  onSelect,
  onMouseEnter,
  onMouseLeave,
  className,
}: CommentThreadCardProps) {
  const replyMutation = useReplyComment(scope);
  const statusMutation = useSetCommentStatus(scope);
  const deleteMutation = useDeleteComment(scope);
  const resolveAuthor = useResolveCommentAuthor(scope.projectId);
  const { user } = useAuth();
  const viewerInitials = initialsFromName(user?.firstName, user?.lastName, user?.email);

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

  const rootAuthor = resolveAuthor(item, item.createdByViewer);
  const replies = item.replies.map((reply, index) => {
    const resolved = resolveAuthor(reply);
    return {
      id: `${item.commentDocumentId}-r-${index}`,
      author: resolved.name,
      authorIsAi: resolved.isAi,
      authorInitials: resolved.initials,
      createdAt: reply.created,
      body: reply.body,
    };
  });

  return (
    <CommentCard
      author={rootAuthor.name}
      authorIsAi={rootAuthor.isAi}
      authorInitials={rootAuthor.initials}
      viewerInitials={viewerInitials}
      createdAt={item.created}
      status={item.status}
      quote={showQuote ? item.quote : null}
      body={item.body}
      replies={replies}
      active={active}
      layout={layout}
      isPending={statusMutation.isPending || deleteMutation.isPending}
      openReplySignal={openReplySignal}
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
