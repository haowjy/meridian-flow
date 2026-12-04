import { t } from "@lingui/core/macro";
import type {
  CommentAttachment,
  RemoveCommentResult,
  WritingCommentThread,
} from "@meridian/contracts/comments";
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
  onClose?: () => void;
  onSelect?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  className?: string;
};

function attachmentLabel(attachment: CommentAttachment): string | null {
  switch (attachment) {
    case "passage-deleted":
      return t`Passage deleted`;
    case "unanchored":
      return t`Unanchored`;
    case "doc-level":
      return t`Document comment`;
    default:
      return null;
  }
}

export function CommentThreadCard({
  scope,
  onDeleted,
  item,
  canComment,
  active = false,
  showQuote = false,
  onClose,
  onSelect,
  onMouseEnter,
  onMouseLeave,
  className,
}: CommentThreadCardProps) {
  const replyMutation = useReplyComment(scope);
  const statusMutation = useSetCommentStatus(scope);
  const deleteMutation = useDeleteComment(scope);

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
        onClose?.();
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

  const replies = item.replies.map((reply, index) => ({
    id: `${item.commentDocumentId}-r-${index}`,
    author: reply.author,
    createdAt: reply.created,
    body: reply.body,
  }));

  return (
    <CommentCard
      author={item.author}
      createdAt={item.created}
      subtitle={attachmentLabel(item.attachment)}
      status={item.status}
      showStatusChip={item.status === "resolved"}
      quote={showQuote ? item.passage : null}
      body={item.body}
      replies={replies}
      active={active}
      compact
      canReply={canComment}
      canToggleStatus={canComment}
      canDelete={canComment && item.canDelete}
      isPending={statusMutation.isPending || deleteMutation.isPending}
      onReply={handleReply}
      onToggleStatus={handleToggleStatus}
      onDelete={handleDelete}
      onClose={onClose}
      onClick={onSelect ? () => onSelect() : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={className}
    />
  );
}
