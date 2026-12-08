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
  showLinks: boolean;
  openCommentCount: number;
  hasPassageComments: boolean;
  linkCount: number;
  rightColumnMode: RightColumnMode;
  viewMode: EditorViewMode;
  onViewModeChange: (mode: EditorViewMode) => void;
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
  viewMode,
  onViewModeChange,
  onToggleComments,
  onToggleLinks,
  onJumpToChapterComments,
}: EditorCommentsBarProps) {
  if (!showComments && !showLinks) return null;

  const commentsVisible = viewMode !== "clean";
  const commentsActive = rightColumnMode === "comments" && hasPassageComments && commentsVisible;
  const linksActive = rightColumnMode === "links";

  const commentsTooltip = hasPassageComments
    ? commentsActive
      ? t`Fold comments`
      : t`Show comments`
    : t`Chapter comments`;
  const linksTooltip = linksActive ? t`Fold links` : t`Show links`;

  const viewModeLabel =
    viewMode === "clean" ? t`Clean` : viewMode === "review" ? t`Review` : t`Writing`;
  const viewModeTooltip =
    viewMode === "clean"
      ? t`View: Clean prose — hides chips and comment highlights`
      : viewMode === "review"
        ? t`View: Review — comment highlights without internal link chips`
        : t`View: Writing — internal link chips and comment highlights`;

  const handleCommentsClick = () => {
    if (!commentsVisible) onViewModeChange("writing");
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
        className="flex shrink-0 items-center gap-0.5"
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
                  "h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                  commentsActive && "bg-ink-fill text-foreground hover:bg-ink-fill-strong",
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
                  "h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                  linksActive && "bg-ink-fill text-foreground hover:bg-ink-fill-strong",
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
                    "h-7 shrink-0 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground",
                    viewMode !== "writing" && "text-foreground",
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
                    {t`Internal link chips and comment highlights`}
                  </span>
                </div>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="review" className="items-start py-1.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{t`Review`}</span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t`Comment highlights without internal link chips`}
                  </span>
                </div>
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="clean" className="items-start py-1.5">
                <div className="flex flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">{t`Clean prose`}</span>
                  <span className="text-[11px] leading-snug text-muted-foreground">
                    {t`Plain reader text; external links stay visible`}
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
