import { t } from "@lingui/core/macro";
import { MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { CommentMarginState } from "../editor-column";

type EditorCommentsBarProps = {
  openCount: number;
  marginState: CommentMarginState;
  onToggleMargin: () => void;
  onJumpToChapterComments: () => void;
};

export function EditorCommentsBar({
  openCount,
  marginState,
  onToggleMargin,
  onJumpToChapterComments,
}: EditorCommentsBarProps) {
  if (openCount === 0) return null;

  const hasMargin = marginState !== "none";
  const isOpen = marginState === "open";
  const label = hasMargin ? (isOpen ? t`Fold comments` : t`Show comments`) : t`Chapter comments`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="quiet"
          aria-label={label}
          aria-pressed={hasMargin ? isOpen : undefined}
          onClick={hasMargin ? onToggleMargin : onJumpToChapterComments}
          className={cn(
            "shrink-0 gap-1 px-1.5 text-muted-foreground",
            isOpen && "bg-ink-fill-strong text-foreground",
          )}
        >
          <MessageSquare className="size-3.5" aria-hidden />
          <span className="text-xs font-medium tabular-nums">{openCount}</span>
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
