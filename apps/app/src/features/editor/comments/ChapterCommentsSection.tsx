import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { ArrowUp } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { type CommentScope, useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { initialsFromName } from "@/features/account/initials";
import { cn } from "@/lib/utils";
import { editorProseHorizontalInset } from "../editor-column";
import { CommentThreadCard } from "./CommentThreadCard";

export type ChapterCommentsHandle = {
  scrollToSection: () => void;
  focusComposer: () => void;
};

type ChapterCommentsSectionProps = {
  ref?: React.Ref<ChapterCommentsHandle>;
  scope: CommentScope;
  openChapterComments: readonly WritingCommentThread[];
  resolvedComments: readonly WritingCommentThread[];
  canComment: boolean;
  onDeleted: (receipt: RemoveCommentResult) => void;
  onSelectAnchoredComment?: (commentId: string) => void;
};

export function ChapterCommentsSection({
  ref,
  scope,
  openChapterComments,
  resolvedComments,
  canComment,
  onDeleted,
  onSelectAnchoredComment,
}: ChapterCommentsSectionProps) {
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [body, setBody] = useState("");
  const addMutation = useAddComment(scope);
  const sectionRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const resolvedListId = useId();
  const { user } = useAuth();
  const viewerInitials = initialsFromName(user?.firstName, user?.lastName, user?.email);

  useEffect(() => {
    setResolvedOpen(false);
    setBody("");
  }, [scope.documentId]);

  useImperativeHandle(ref, () => ({
    scrollToSection() {
      sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    focusComposer() {
      const target = composerRef.current ?? sectionRef.current;
      target?.scrollIntoView({ block: "center", behavior: "smooth" });
      composerRef.current?.focus();
    },
  }));

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed || addMutation.isPending) return;
    try {
      await addMutation.mutateAsync({ body: trimmed });
      setBody("");
    } catch (error) {
      notifyFailure({
        key: `comment-add:${scope.documentId}`,
        title: t`Couldn't add comment`,
        detail: error,
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      if (!body.trim()) composerRef.current?.blur();
    }
  };

  return (
    <section
      ref={sectionRef}
      data-chapter-comments-section=""
      aria-label={t`Comments`}
      className={cn("shrink-0 cursor-default", editorProseHorizontalInset, "pb-16")}
    >
      <div className="flex flex-col gap-3 border-t border-border-subtle pt-6">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            <Trans>Comments</Trans>
          </h2>
          {resolvedComments.length > 0 ? (
            <Button
              type="button"
              size="xs"
              variant="quiet"
              aria-expanded={resolvedOpen}
              aria-controls={resolvedListId}
              onClick={() => setResolvedOpen((open) => !open)}
            >
              {resolvedOpen ? (
                <Trans>Hide resolved</Trans>
              ) : (
                <Trans>Show resolved ({resolvedComments.length})</Trans>
              )}
            </Button>
          ) : null}
        </div>

        {openChapterComments.length > 0 ? (
          <div className="flex flex-col gap-5">
            {openChapterComments.map((item) => (
              <CommentThreadCard
                key={item.commentDocumentId}
                scope={scope}
                onDeleted={onDeleted}
                item={item}
                canComment={canComment}
                showQuote
                layout="row"
              />
            ))}
          </div>
        ) : null}

        {resolvedOpen && resolvedComments.length > 0 ? (
          <div id={resolvedListId} className="flex flex-col gap-5 opacity-75">
            {resolvedComments.map((item) => (
              <CommentThreadCard
                key={item.commentDocumentId}
                scope={scope}
                onDeleted={onDeleted}
                item={item}
                canComment={canComment}
                showQuote
                layout="row"
                onSelect={
                  item.attachment === "anchored" && onSelectAnchoredComment
                    ? () => onSelectAnchoredComment(item.commentDocumentId)
                    : undefined
                }
              />
            ))}
          </div>
        ) : null}

        {canComment ? (
          <div className="flex items-start gap-1.5">
            <Avatar>{viewerInitials}</Avatar>
            <textarea
              ref={composerRef}
              rows={1}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={t`Comment on this chapter`}
              disabled={addMutation.isPending}
              className="min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-relaxed text-foreground [field-sizing:content] placeholder:text-muted-foreground focus:outline-none"
            />
            <IconButton
              size="xs"
              label={t`Comment`}
              disabled={addMutation.isPending || !body.trim()}
              onClick={() => void submit()}
            >
              <ArrowUp className="size-3.5" aria-hidden />
            </IconButton>
          </div>
        ) : null}
      </div>
    </section>
  );
}
