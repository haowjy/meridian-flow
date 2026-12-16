import { t } from "@lingui/core/macro";
import { ArrowDown, ArrowUp } from "lucide-react";

import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";

export function ReviewStepper({
  count,
  focusedIndex,
  disabled,
  onStep,
  touch = false,
  crosses = false,
}: {
  count: number;
  focusedIndex: number;
  disabled: boolean;
  onStep: (direction: 1 | -1) => void;
  touch?: boolean;
  crosses?: boolean;
}) {
  const stepDisabled = disabled || (count <= 1 && !crosses);
  const position = focusedIndex + 1;
  const shown = focusedIndex >= 0 ? `${position} / ${count}` : count > 0 ? `${count}` : "0 / 0";
  const reserve = `${Math.max(1, count)} / ${Math.max(1, count)}`;
  return (
    <fieldset
      data-review-stepper
      aria-label={crosses ? t`Changes in this draft` : t`Changes in this chapter`}
      tabIndex={-1}
      className="focus-ring m-0 flex min-w-0 items-center gap-0.5 rounded-md border-0 p-0"
    >
      <IconButton
        size="xs"
        variant="quiet"
        label={t`Previous change`}
        disabled={stepDisabled}
        onClick={() => onStep(-1)}
        className="size-6 rounded-md"
      >
        <ArrowUp aria-hidden />
      </IconButton>
      <span
        className={cn(
          "inline-grid place-items-center whitespace-nowrap px-1 text-center text-xs font-medium text-muted-foreground tabular-nums",
          touch && "text-sm",
        )}
        aria-live="polite"
      >
        <span aria-hidden className="invisible col-start-1 row-start-1 select-none">
          {reserve}
        </span>
        <span className="col-start-1 row-start-1">{shown}</span>
      </span>
      <IconButton
        size="xs"
        variant="quiet"
        label={t`Next change`}
        disabled={stepDisabled}
        onClick={() => onStep(1)}
        className="size-6 rounded-md"
      >
        <ArrowDown aria-hidden />
      </IconButton>
    </fieldset>
  );
}
