import { t } from "@lingui/core/macro";
import { ChevronDown, Eye, EyeOff, Link2, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

  const viewModeLabel =
    viewMode === "clean" ? t`Clean` : viewMode === "review" ? t`Review` : t`Writing`;
  const viewModeTooltip =
    viewMode === "clean"
      ? t`View: Clean prose — plain reader text; web links stay visible`
      : viewMode === "review"
        ? t`View: Review — comments without references`
        : t`View: Writing — shows references and comments`;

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

        <DropdownMenu>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="xs"
                  variant="quiet"
                  aria-label={viewModeTooltip}
                  className={cn(
                    "h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:bg-transparent hover:text-foreground",
                    viewMode !== "writing" && "font-medium text-foreground",
                  )}
                >
                  {viewMode === "clean" ? (
                    <EyeOff className="size-3.5" aria-hidden />
                  ) : (
                    <Eye className="size-3.5" aria-hidden />
                  )}
                  <span className="hidden @xl:inline">{viewModeLabel}</span>
                  <ChevronDown className="size-3 opacity-60" aria-hidden />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{viewModeTooltip}</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuRadioGroup
              value={viewMode}
              onValueChange={(value) => onViewModeChange(value as EditorViewMode)}
            >
              <DropdownMenuRadioItem value="writing" className="items-start py-1.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{t`Writing`}</span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t`Shows references and comments`}
                  </span>
                </div>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="review" className="items-start py-1.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{t`Review`}</span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t`Comments without references`}
                  </span>
                </div>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="clean" className="items-start py-1.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{t`Clean prose`}</span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t`Plain reader text; web links stay visible`}
                  </span>
                </div>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </TooltipProvider>
  );
}
