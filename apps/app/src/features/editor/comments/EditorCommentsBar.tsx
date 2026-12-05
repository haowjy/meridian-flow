import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CommentScope } from "@/client/query/useComments";
import { Button } from "@/components/ui/button";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CommentThreadCard } from "./CommentThreadCard";

type EditorCommentsBarProps = {
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  comments: readonly WritingCommentThread[];
  showComments: boolean;
  onToggleShowComments: () => void;
  canComment: boolean;
  onSelectComment?: (commentId: string) => void;
};

export function EditorCommentsBar({
  scope,
  onDeleted,
  comments,
  showComments,
  onToggleShowComments,
  canComment,
  onSelectComment,
}: EditorCommentsBarProps) {
  const [listOpen, setListOpen] = useState(false);
  const [resolvedOpen, setResolvedOpen] = useState(false);
  const resolvedSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (resolvedOpen) {
      resolvedSectionRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }, [resolvedOpen]);

  if (comments.length === 0) return null;

  const openUnlinked = comments.filter(
    (item) => item.status === "open" && item.attachment === "unlinked",
  );
  const openAnchored = comments.filter(
    (item) => item.status === "open" && item.attachment === "anchored",
  );
  const openComments = [...openUnlinked, ...openAnchored];
  const resolvedComments = comments.filter((item) => item.status === "resolved");

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {openComments.length > 0 ? (
        <Button
          type="button"
          size="xs"
          variant="quiet"
          onClick={onToggleShowComments}
          className={cn(
            "text-muted-foreground",
            !showComments && "bg-ink-fill-strong text-foreground",
          )}
        >
          {showComments ? <Trans>Hide comments</Trans> : <Trans>Show comments</Trans>}
        </Button>
      ) : null}

      <Popover open={listOpen} onOpenChange={setListOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="xs"
            variant="quiet"
            aria-expanded={listOpen}
            className={cn(
              "gap-1.5 text-muted-foreground",
              listOpen && "bg-ink-fill-strong text-foreground",
            )}
          >
            <MessageSquare className="size-3.5" aria-hidden />
            <span>{t`Comments (${comments.length})`}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          sideOffset={8}
          collisionPadding={12}
          className="flex max-h-[min(32rem,70vh)] w-80 flex-col gap-2 overflow-y-auto p-2.5 shadow-modal"
        >
          {openComments.length > 0 ? (
            openComments.map((item) => (
              <CommentThreadCard
                key={item.commentDocumentId}
                scope={scope}
                onDeleted={onDeleted}
                item={item}
                canComment={canComment}
                showQuote
                onSelect={
                  item.attachment === "anchored" && onSelectComment
                    ? () => onSelectComment(item.commentDocumentId)
                    : undefined
                }
              />
            ))
          ) : (
            <div className="px-0.5 text-xs text-muted-foreground">
              <Trans>No open comments</Trans>
            </div>
          )}

          {resolvedComments.length > 0 ? (
            <div
              ref={resolvedSectionRef}
              className={cn(
                "flex flex-col gap-2",
                openComments.length > 0 && "border-t border-border-subtle pt-2",
              )}
            >
              <FoldToggle
                open={resolvedOpen}
                onToggle={() => setResolvedOpen((v) => !v)}
                className="w-full px-0.5 text-xs font-medium"
              >
                <Trans>Resolved ({resolvedComments.length})</Trans>
              </FoldToggle>
              {resolvedOpen
                ? resolvedComments.map((item) => (
                    <CommentThreadCard
                      key={item.commentDocumentId}
                      scope={scope}
                      onDeleted={onDeleted}
                      item={item}
                      canComment={canComment}
                      showQuote
                    />
                  ))
                : null}
            </div>
          ) : null}
        </PopoverContent>
      </Popover>
    </div>
  );
}
