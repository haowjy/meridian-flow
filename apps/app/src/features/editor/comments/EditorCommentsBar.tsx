import { t } from "@lingui/core/macro";
import { Link2, MessageSquare } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import type { RightColumnMode } from "./useCommentMarginState";

type EditorCommentsBarProps = {
  showComments: boolean;
  showReferences: boolean;
  documentKind: "chapter" | "note";
  openCommentCount: number;
  hasPassageComments: boolean;
  referenceCount: number;
  rightColumnMode: RightColumnMode;
  onToggleComments: () => void;
  onToggleReferences: () => void;
  onPrefetchReferences?: () => void;
  onJumpToChapterComments: () => void;
};

const toggleButtonClass =
  "focus-ring interactive inline-flex h-6 shrink-0 items-center justify-center gap-1 rounded-md border border-transparent px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:text-foreground coarse:min-h-11 coarse:min-w-11";

export function EditorCommentsBar({
  showComments,
  showReferences,
  documentKind,
  openCommentCount,
  hasPassageComments,
  referenceCount,
  rightColumnMode,
  onToggleComments,
  onToggleReferences,
  onPrefetchReferences,
  onJumpToChapterComments,
}: EditorCommentsBarProps) {
  if (!showComments && !showReferences) return null;

  const commentsActive = rightColumnMode === "comments" && hasPassageComments;
  const referencesActive = rightColumnMode === "references";

  const commentsTooltip = hasPassageComments
    ? commentsActive
      ? t`Fold comments`
      : t`Show comments`
    : documentKind === "note"
      ? t`Note comments`
      : t`Chapter comments`;
  const referencesTooltip = referencesActive ? t`Fold references` : t`Show references`;

  const handleCommentsClick = () => {
    onToggleComments();
    if (!hasPassageComments) onJumpToChapterComments();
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
              <button
                type="button"
                aria-label={commentsTooltip}
                aria-pressed={hasPassageComments ? commentsActive : undefined}
                onClick={handleCommentsClick}
                className={toggleButtonClass}
              >
                <MessageSquare className="size-3.5" aria-hidden />
                {openCommentCount > 0 ? (
                  <span className="tabular-nums">{openCommentCount}</span>
                ) : null}
              </button>
            </TooltipTrigger>
            <TooltipContent>{commentsTooltip}</TooltipContent>
          </Tooltip>
        ) : null}

        {showReferences ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={referencesTooltip}
                aria-pressed={referencesActive}
                onClick={onToggleReferences}
                onPointerEnter={onPrefetchReferences}
                onFocus={onPrefetchReferences}
                className={toggleButtonClass}
              >
                <Link2 className="size-3.5" aria-hidden />
                {referenceCount > 0 ? <span className="tabular-nums">{referenceCount}</span> : null}
              </button>
            </TooltipTrigger>
            <TooltipContent>{referencesTooltip}</TooltipContent>
          </Tooltip>
        ) : null}
      </div>
    </TooltipProvider>
  );
}
