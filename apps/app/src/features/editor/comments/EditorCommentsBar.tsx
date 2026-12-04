import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { MessageSquare } from "lucide-react";
import { useState } from "react";
import type { CommentScope } from "@/client/query/useComments";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { CommentThreadCard } from "./CommentThreadCard";

type EditorCommentsBarProps = {
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  comments: readonly WritingCommentThread[];
  showComments: boolean;
  onToggleShowComments: () => void;
  showResolved: boolean;
  onToggleShowResolved: () => void;
  canComment: boolean;
};

export function EditorCommentsBar({
  scope,
  onDeleted,
  comments,
  showComments,
  onToggleShowComments,
  showResolved,
  onToggleShowResolved,
  canComment,
}: EditorCommentsBarProps) {
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);

  const openCount = comments.filter((item) => item.status === "open").length;
  const resolvedCount = comments.filter((item) => item.status === "resolved").length;
  const unlinked = comments.filter(
    (item) => item.attachment !== "anchored" && (showResolved || item.status === "open"),
  );

  if (comments.length === 0) return null;

  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {unlinked.length > 0 ? (
        <Popover open={unlinkedOpen} onOpenChange={setUnlinkedOpen}>
          <PopoverTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="quiet"
              aria-expanded={unlinkedOpen}
              className="gap-1.5 text-muted-foreground"
            >
              <span className="size-1.5 rounded-full bg-comment-border" aria-hidden />
              <span>
                <Trans>{unlinked.length} unlinked</Trans>
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            sideOffset={8}
            collisionPadding={12}
            className="flex max-h-96 w-80 flex-col gap-2 overflow-y-auto p-2.5 shadow-modal"
          >
            <div className="px-0.5 text-xs font-medium text-muted-foreground">
              <Trans>Unlinked comments</Trans>
            </div>
            {unlinked.map((item) => (
              <CommentThreadCard
                key={item.commentDocumentId}
                scope={scope}
                onDeleted={onDeleted}
                item={item}
                canComment={canComment}
                showQuote
              />
            ))}
          </PopoverContent>
        </Popover>
      ) : null}

      {resolvedCount > 0 ? (
        <Button
          type="button"
          size="xs"
          variant="quiet"
          aria-pressed={showResolved}
          onClick={onToggleShowResolved}
          className={cn(
            "text-muted-foreground",
            showResolved && "bg-ink-fill-strong text-foreground",
          )}
        >
          {showResolved ? <Trans>Hide resolved</Trans> : <Trans>Show resolved</Trans>}
        </Button>
      ) : null}

      {openCount > 0 ? (
        <Button
          type="button"
          size="xs"
          variant="quiet"
          aria-pressed={showComments}
          onClick={onToggleShowComments}
          className={cn(
            "gap-1.5 text-muted-foreground",
            showComments && "bg-ink-fill-strong text-foreground",
          )}
        >
          <MessageSquare className="size-3.5" aria-hidden />
          <span>
            {showComments ? t`Hide comments (${openCount})` : t`Show comments (${openCount})`}
          </span>
        </Button>
      ) : null}
    </div>
  );
}
