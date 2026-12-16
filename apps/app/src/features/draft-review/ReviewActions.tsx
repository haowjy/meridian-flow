import { t } from "@lingui/core/macro";
import { Check, Loader2, X } from "lucide-react";
import { type MouseEventHandler, type ReactNode, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

type ReviewScope = "change" | "document" | "all";
type ReviewDensity = "full" | "icon";
type CollapseBelow = "sm" | "md";

const COLLAPSE_BUTTON: Record<CollapseBelow, string> = {
  sm: "@max-[288px]/section-header:w-6 @max-[288px]/section-header:px-0",
  md: "@max-[324px]/section-header:w-6 @max-[324px]/section-header:px-0",
};
const COLLAPSE_ICON: Record<CollapseBelow, string> = {
  sm: "hidden @max-[288px]/section-header:inline-flex",
  md: "hidden @max-[324px]/section-header:inline-flex",
};
const COLLAPSE_WORD: Record<CollapseBelow, string> = {
  sm: "@max-[288px]/section-header:hidden",
  md: "@max-[324px]/section-header:hidden",
};

function reviewActionNames(
  action: "apply" | "discard",
  scope: ReviewScope,
): { word: string; name: string } {
  if (action === "apply") {
    const name =
      scope === "change" ? t`Apply` : scope === "document" ? t`Apply file` : t`Apply all`;
    return { word: scope === "all" ? name : t`Apply`, name };
  }
  const name =
    scope === "change" ? t`Discard` : scope === "document" ? t`Discard file` : t`Discard all`;
  return { word: scope === "all" ? name : t`Discard`, name };
}

type ReviewActionsProps = {
  scope: ReviewScope;
  labels?: { apply: string; discard: string };
  words?: { discard?: string };
  named?: boolean;
  density: ReviewDensity;
  showApplyIcon?: boolean;
  collapseBelow?: CollapseBelow;
  row?: boolean;
  onDiscard?: MouseEventHandler<HTMLButtonElement>;
  onApply?: MouseEventHandler<HTMLButtonElement>;
  disabled?: boolean;
  applyDisabled?: boolean;
  applying?: boolean;
  touch?: boolean;
  className?: string;
};

export function ReviewActions({
  scope,
  labels,
  words,
  named = false,
  density,
  showApplyIcon = false,
  collapseBelow,
  row = false,
  onDiscard,
  onApply,
  disabled = false,
  applyDisabled = false,
  applying = false,
  touch = false,
  className,
}: ReviewActionsProps) {
  const names = (action: "apply" | "discard") => {
    const scoped = reviewActionNames(action, scope);
    const name = labels?.[action] ?? scoped.name;
    const word = action === "discard" ? words?.discard : undefined;
    return { word: word ?? (named ? name : scoped.word), name };
  };
  return (
    <span
      data-review-actions
      className={cn(
        "flex shrink-0 items-center whitespace-nowrap",
        touch ? "gap-3" : "gap-1.5",
        className,
      )}
    >
      {onDiscard ? (
        <ReviewActionButton
          density={density}
          collapseBelow={collapseBelow}
          {...names("discard")}
          icon={<X aria-hidden />}
          variant="quiet"
          touch={touch}
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            onDiscard(event);
          }}
        />
      ) : null}
      {onApply ? (
        <ReviewActionButton
          density={density}
          collapseBelow={collapseBelow}
          {...names("apply")}
          icon={applying ? <Loader2 aria-hidden className="animate-spin" /> : <Check aria-hidden />}
          showIcon={showApplyIcon}
          busy={applying}
          variant={row ? "row" : "default"}
          touch={touch}
          disabled={disabled || applyDisabled}
          onClick={onApply}
        />
      ) : null}
    </span>
  );
}

function ReviewActionButton({
  density,
  collapseBelow,
  word,
  name,
  icon,
  showIcon = false,
  busy = false,
  variant,
  touch,
  disabled,
  onClick,
}: {
  density: ReviewDensity;
  collapseBelow?: CollapseBelow;
  word: string;
  name: string;
  icon: ReactNode;
  showIcon?: boolean;
  busy?: boolean;
  variant: "quiet" | "default" | "row";
  touch: boolean;
  disabled: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}) {
  const iconOnly = density === "icon";
  const responsive = !iconOnly && !touch && collapseBelow;
  const [tooltip, setTooltip] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip
      open={tooltip}
      onOpenChange={(open) => {
        if (!open) {
          setTooltip(false);
          return;
        }
        const collapsed = Boolean(
          responsive && buttonRef.current && buttonRef.current.offsetWidth <= 32,
        );
        setTooltip(iconOnly || collapsed || name !== word);
      }}
    >
      <TooltipTrigger asChild>
        <Button
          ref={buttonRef}
          variant={variant === "row" ? "ghost" : variant}
          size="xs"
          aria-label={name}
          disabled={disabled}
          onClick={onClick}
          className={cn(
            variant === "row" && "text-jade-text",
            showIcon && !iconOnly && "px-2.5 has-[>svg]:px-2.5",
            "coarse:min-w-11",
            iconOnly && "w-6 px-0",
            responsive && COLLAPSE_BUTTON[responsive],
            touch && "h-11 min-w-11 px-4 text-sm [&_svg:not([class*='size-'])]:size-5",
            touch && iconOnly && "w-11",
          )}
        >
          {busy || iconOnly || showIcon ? (
            icon
          ) : responsive ? (
            <span className={COLLAPSE_ICON[responsive]}>{icon}</span>
          ) : null}
          {iconOnly ? null : responsive ? (
            <span className={COLLAPSE_WORD[responsive]}>{word}</span>
          ) : (
            word
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{name}</TooltipContent>
    </Tooltip>
  );
}
