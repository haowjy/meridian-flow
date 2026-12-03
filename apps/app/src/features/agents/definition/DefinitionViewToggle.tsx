import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Code2 } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export function DefinitionViewToggle({
  inSource,
  canReturnToFields,
  draftReview = false,
  onToggle,
}: {
  inSource: boolean;
  canReturnToFields: boolean;
  draftReview?: boolean;
  onToggle: () => void;
}) {
  useLingui();
  const pressed = draftReview || inSource;
  const locked = draftReview || (inSource && !canReturnToFields);
  const tooltip = draftReview
    ? t`Raw Markdown is shown while reviewing AI changes`
    : t`View and edit the underlying Markdown file (YAML settings and instructions)`;

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-definition-view-toggle=""
          aria-pressed={pressed}
          aria-disabled={locked || undefined}
          onClick={(event) => {
            if (locked) {
              event.preventDefault();
              return;
            }
            onToggle();
          }}
          className={cn(
            "focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs transition-colors coarse:h-11 coarse:px-3",
            pressed
              ? "bg-ink-fill-strong font-medium text-foreground"
              : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
            locked && "cursor-not-allowed opacity-60",
          )}
        >
          <Code2 aria-hidden className="size-3.5 shrink-0" />
          <span>{t`Markdown`}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-64">
        {tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
