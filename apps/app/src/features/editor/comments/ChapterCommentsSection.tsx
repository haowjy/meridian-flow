import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { type KeyboardEvent, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { type CommentScope, useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { initialsFromName } from "@/features/account/initials";
import { cn } from "@/lib/utils";
import { editorProseHorizontalInset, editorProseScrollPastEnd } from "../editor-column";
import { CommentThreadCard } from "./CommentThreadCard";

export type ChapterCommentsHandle = {
  scrollToSection: () => void;
  focusComposer: () => void;
};

type ChapterCommentsSectionProps = {
  ref?: React.Ref<ChapterCommentsHandle>;
  scope: CommentScope;
  documentName: string | null;
  openChapterComments: readonly WritingCommentThread[];
  resolvedComments: readonly WritingCommentThread[];
  canComment: boolean;
  onDeleted: (receipt: RemoveCommentResult) => void;
  onSelectAnchoredComment?: (commentId: string) => void;
};

export function ChapterCommentsSection({
  ref,
  scope,
  documentName,
  openChapterComments,
  resolvedComments,
  canComment,
  onDeleted,
  onSelectAnchoredComment,
}: ChapterCommentsSectionProps) {
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const [body, setBody] = useState("");
  const [composerFocused, setComposerFocused] = useState(false);
  const addMutation = useAddComment(scope);
  const sectionRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const resolvedListId = useId();
  const { user } = useAuth();
  const viewerInitials = initialsFromName(user?.firstName, user?.lastName, user?.email);

  useEffect(() => {
    setResolvedOpen(false);
    setBody("");
    setComposerFocused(false);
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
      setComposerFocused(false);
    } catch (error) {
      notifyFailure({
        key: `comment-add:${scope.documentId}`,
        title: t`Couldn't add comment`,
        detail: error,
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      if (!body.trim()) {
        setComposerFocused(false);
        composerRef.current?.blur();
      }
    }
  };

  const showActions = composerFocused || body.trim().length > 0;

  return (
    <section
      ref={sectionRef}
      data-chapter-comments-section=""
      aria-label={documentName ? t`Comments on ${documentName}` : t`Comments on this chapter`}
      className={cn(
        "shrink-0 cursor-default",
        editorProseHorizontalInset,
        editorProseScrollPastEnd,
      )}
    >
      <div className="flex flex-col gap-3 border-t border-border-subtle pt-6">
        <h2 className="text-xs font-medium text-muted-foreground">
          {documentName ? (
            <Trans>Comments on {documentName}</Trans>
          ) : (
            <Trans>Comments on this chapter</Trans>
          )}
        </h2>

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

        {canComment ? (
          <div className="flex items-start gap-1.5">
            <Avatar>{viewerInitials}</Avatar>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <textarea
                ref={composerRef}
                rows={showActions ? 3 : 1}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                onFocus={() => setComposerFocused(true)}
                onBlur={() => {
                  if (!body.trim()) setComposerFocused(false);
                }}
                onKeyDown={handleKeyDown}
                placeholder={t`Comment on this chapter`}
                disabled={addMutation.isPending}
                className="w-full resize-none bg-transparent py-1 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
              {showActions ? (
                <div className="flex items-center justify-end gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="quiet"
                    disabled={addMutation.isPending}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setBody("");
                      setComposerFocused(false);
                      composerRef.current?.blur();
                    }}
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="default"
                    disabled={addMutation.isPending || !body.trim()}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void submit()}
                  >
                    <Trans>Comment</Trans>
                  </Button>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        {resolvedComments.length > 0 ? (
          <div className="flex flex-col gap-2 pt-1">
            <FoldToggle
              open={resolvedOpen}
              onToggle={() => setResolvedOpen((v) => !v)}
              aria-controls={resolvedListId}
              className="w-fit text-xs font-medium"
            >
              <Trans>Resolved ({resolvedComments.length})</Trans>
            </FoldToggle>
            {resolvedOpen ? (
              <div id={resolvedListId} className="flex flex-col gap-5 pt-2">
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
          </div>
        ) : null}
      </div>
    </section>
  );
}
