import { t } from "@lingui/core/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { parseRequestId } from "@meridian/contracts/request-id";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useMemo, useRef } from "react";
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
import { useSourceThread } from "@/features/chat/derivation/SourceChatLink";
import { useChatNavigation } from "@/features/project/routing/chat-navigation";
import { CommentComposer, type CommentComposerHandle } from "./CommentComposer";
import { setReplyDraft, useReplyDraft } from "./comment-drafts";

function CommentAuthorLink({ name, threadId }: { name: string; threadId: string }) {
  const { trashed } = useSourceThread(threadId, null);
  const { openChat } = useChatNavigation();
  if (trashed !== false) return name;
  return (
    <button
      type="button"
      className="focus-ring max-w-full truncate rounded-sm align-bottom underline decoration-border underline-offset-2 hover:decoration-foreground"
      aria-label={t`Open chat by ${name}`}
      onClick={() => void openChat(threadId)}
    >
      {name}
    </button>
  );
}

type CommentThreadCardProps = {
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  item: WritingCommentThread;
  canComment: boolean;
  active?: boolean;
  showQuote?: boolean;
  quoteLabel?: string;
  layout?: CommentCardLayout;
  onSelect?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  className?: string;
};

type ResolvedAuthor = {
  name: string;
  isAi: boolean;
  initials?: string;
  threadId?: string;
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
    {
      author,
      authorUserId,
      authorThreadId,
    }: Pick<WritingCommentThread, "author" | "authorUserId" | "authorThreadId">,
    createdByViewer = false,
  ): ResolvedAuthor => {
    const name = author.trim();
    if (!authorUserId) {
      const agentName = agentNameBySlug.get(name);
      if (authorThreadId || agentName || name === "Agent") {
        return {
          name: agentName || name || "Agent",
          isAi: true,
          threadId: parseRequestId(authorThreadId) ?? undefined,
        };
      }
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
  quoteLabel,
  layout = "margin",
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
  const replyDraft = useReplyDraft(item.commentDocumentId);
  const replyComposerRef = useRef<CommentComposerHandle | null>(null);

  const handleReply = async (body: string): Promise<boolean> => {
    try {
      await replyMutation.mutateAsync({ commentId: item.commentDocumentId, body });
      return true;
    } catch (error) {
      notifyFailure({
        key: `comment-reply:${item.commentDocumentId}`,
        title: t`Couldn't reply`,
        detail: error,
      });
      return false;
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

  const labelFor = ({ name, threadId }: ResolvedAuthor) =>
    threadId ? <CommentAuthorLink name={name} threadId={threadId} /> : undefined;
  const rootAuthor = resolveAuthor(item, item.createdByViewer);
  const replies = item.replies.map((reply, index) => {
    const resolved = resolveAuthor(reply);
    return {
      id: `${item.commentDocumentId}-r-${index}`,
      author: resolved.name,
      authorLabel: labelFor(resolved),
      authorIsAi: resolved.isAi,
      authorInitials: resolved.initials,
      createdAt: reply.created,
      body: reply.body,
    };
  });

  return (
    <CommentCard
      author={rootAuthor.name}
      authorLabel={labelFor(rootAuthor)}
      authorIsAi={rootAuthor.isAi}
      authorInitials={rootAuthor.initials}
      viewerInitials={viewerInitials}
      createdAt={item.created}
      status={item.status}
      quote={showQuote ? item.quote : null}
      quoteLabel={showQuote ? quoteLabel : undefined}
      body={item.body}
      replies={replies}
      active={active}
      layout={layout}
      isPending={statusMutation.isPending || deleteMutation.isPending}
      reply={
        canComment
          ? {
              hasDraft: Boolean(replyDraft),
              render: ({ autoFocus, onCloseEmpty, onDismissEmpty, className: boxClassName }) => (
                <CommentComposer
                  key={item.commentDocumentId}
                  ref={replyComposerRef}
                  initialDraft={replyDraft?.snapshot ?? null}
                  onDraftChange={(draft) => setReplyDraft(item.commentDocumentId, draft)}
                  onSubmit={async (body) => {
                    const ok = await handleReply(body);
                    if (ok) onDismissEmpty();
                    return ok;
                  }}
                  onCloseEmpty={() => {
                    onCloseEmpty();
                    replyComposerRef.current?.blur();
                  }}
                  onDismissEmpty={onDismissEmpty}
                  placeholder={t`Reply…`}
                  submitLabel={t`Reply`}
                  disabled={replyMutation.isPending}
                  autoFocus={autoFocus}
                  className={boxClassName}
                />
              ),
            }
          : undefined
      }
      onToggleStatus={canComment ? handleToggleStatus : undefined}
      onDelete={canComment && item.canDelete ? handleDelete : undefined}
      onClick={onSelect ? () => onSelect() : undefined}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={className}
    />
  );
}
