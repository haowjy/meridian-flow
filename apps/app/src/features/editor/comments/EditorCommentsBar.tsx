import { t } from "@lingui/core/macro";
import { Link2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { RightColumnMode } from "./useCommentMarginState";

export type EditorViewMode = "writing" | "review" | "clean";

type EditorCommentsBarProps = {
  showComments: boolean;
  showReferences: boolean;
  openCommentCount: number;
  hasPassageComments: boolean;
  referenceCount: number;
  rightColumnMode: RightColumnMode;
  viewMode: EditorViewMode;
  onViewModeChange: (mode: EditorViewMode) => void;
  onToggleComments: () => void;
  onToggleReferences: () => void;
  onJumpToChapterComments: () => void;
};

export function EditorCommentsBar({
  showComments,
  showReferences,
  openCommentCount,
  hasPassageComments,
  referenceCount,
  rightColumnMode,
  viewMode,
  onViewModeChange,
  onToggleComments,
  onToggleReferences,
  onJumpToChapterComments,
}: EditorCommentsBarProps) {
  if (!showComments && !showReferences) return null;

  const commentsVisible = viewMode !== "clean";
  const commentsActive = rightColumnMode === "comments" && hasPassageComments && commentsVisible;
  const referencesActive = rightColumnMode === "references";

  const commentsTooltip = hasPassageComments
    ? commentsActive
      ? t`Fold comments`
      : t`Show comments`
    : t`Chapter comments`;
  const referencesTooltip = referencesActive ? t`Fold references` : t`Show references`;

  const handleCommentsClick = () => {
    if (!commentsVisible) onViewModeChange("writing");
    if (hasPassageComments) {
      onToggleComments();
    } else {
      if (referencesActive) onToggleReferences();
      onJumpToChapterComments();
    }
  };

  return (
    <TooltipProvider delayDuration={400}>
      <div
        role="toolbar"
        aria-label={t`Right column view`}
        className="flex shrink-0 items-center gap-1"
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
                  "relative h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-transparent!",
                  commentsActive &&
                    "font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[1.5px] after:rounded-full after:bg-foreground",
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

        {showReferences ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="xs"
                variant="quiet"
                aria-label={referencesTooltip}
                aria-pressed={referencesActive}
                onClick={onToggleReferences}
                className={cn(
                  "relative h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground aria-pressed:bg-transparent!",
                  referencesActive &&
                    "font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-[1.5px] after:rounded-full after:bg-foreground",
                )}
              >
                <Link2 className="size-3.5" aria-hidden />
                <span className="hidden @xl:inline">{t`References`}</span>
                {referenceCount > 0 ? (
                  <span className="font-medium tabular-nums">{referenceCount}</span>
                ) : null}
              </Button>
            </TooltipTrigger>
            <TooltipContent>{referencesTooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
