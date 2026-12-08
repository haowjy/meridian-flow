import { t } from "@lingui/core/macro";
import { Link2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { RightColumnMode } from "./useCommentMarginState";

type EditorCommentsBarProps = {
  showComments: boolean;
  showLinks: boolean;
  openCommentCount: number;
  hasPassageComments: boolean;
  linkCount: number;
  rightColumnMode: RightColumnMode;
  onToggleComments: () => void;
  onToggleLinks: () => void;
  onJumpToChapterComments: () => void;
};

export function EditorCommentsBar({
  showComments,
  showLinks,
  openCommentCount,
  hasPassageComments,
  linkCount,
  rightColumnMode,
  onToggleComments,
  onToggleLinks,
  onJumpToChapterComments,
}: EditorCommentsBarProps) {
  if (!showComments && !showLinks) return null;

  const commentsActive = rightColumnMode === "comments" && hasPassageComments;
  const linksActive = rightColumnMode === "links";

  const commentsTooltip = hasPassageComments
    ? commentsActive
      ? t`Fold comments`
      : t`Show comments`
    : t`Chapter comments`;
  const linksTooltip = linksActive ? t`Fold links` : t`Show links`;

  const handleCommentsClick = () => {
    if (hasPassageComments) {
      onToggleComments();
    } else {
      if (linksActive) onToggleLinks();
      onJumpToChapterComments();
    }
  };

  return (
    <TooltipProvider delayDuration={400}>
      <div
        role="toolbar"
        aria-label={t`Right column view`}
        className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-ink-fill/55 p-0.5"
      >
        {showComments ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="quiet"
                aria-label={commentsTooltip}
                aria-pressed={hasPassageComments ? commentsActive : undefined}
                onClick={handleCommentsClick}
                className={cn(
                  "h-6 shrink-0 gap-1 rounded-[5px] px-1.5 text-xs text-muted-foreground hover:text-foreground",
                  commentsActive && "bg-card text-foreground shadow-xs hover:bg-card",
                )}
              >
                <MessageSquare className="size-3.5" aria-hidden />
                <span className="hidden @xl:inline">{t`Comments`}</span>
                {openCommentCount > 0 ? (
                  <span className="font-medium tabular-nums">{openCommentCount}</span>
                ) : null}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{commentsTooltip}</TooltipContent>
          </Tooltip>
        ) : null}

        {showLinks ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="quiet"
                aria-label={linksTooltip}
                aria-pressed={linksActive}
                onClick={onToggleLinks}
                className={cn(
                  "h-6 shrink-0 gap-1 rounded-[5px] px-1.5 text-xs text-muted-foreground hover:text-foreground",
                  linksActive && "bg-card text-foreground shadow-xs hover:bg-card",
                )}
              >
                <Link2 className="size-3.5" aria-hidden />
                <span className="hidden @xl:inline">{t`Links`}</span>
                {linkCount > 0 ? (
                  <span className="font-medium tabular-nums">{linkCount}</span>
                ) : null}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{linksTooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
