import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { role } from "@/components/ui/roles";
import { tabListKeys } from "@/components/ui/tab-keys";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type SegmentedTabOption<T extends string> = {
  value: T;
  tooltip?: ReactNode;
  disabled?: boolean;
} & (
  | { label: ReactNode; ariaLabel?: string; icon?: LucideIcon }
  | { label?: undefined; ariaLabel: string; icon: LucideIcon }
);

type SegmentedTabsBaseProps<T extends string> = {
  label: string;
  options: readonly SegmentedTabOption<T>[];
  fill?: boolean;
  compact?: boolean;
  tone?: "raised" | "flat";
  className?: string;
};

type SegmentedTabsProps<T extends string> =
  | (SegmentedTabsBaseProps<T> & {
      allowDeselect?: false;
      value: T;
      onChange: (value: T) => void;
    })
  | (SegmentedTabsBaseProps<T> & {
      allowDeselect: true;
      value: T | null;
      onChange: (value: T | null) => void;
    });

export function SegmentedTabs<T extends string>(props: SegmentedTabsProps<T>) {
  const {
    label,
    value,
    options,
    fill = false,
    compact = false,
    tone = "raised",
    className,
  } = props;
  const selectOption = (next: T) => {
    props.onChange(next);
  };
  const keys = tabListKeys(
    options.filter((option) => !option.disabled).map((option) => option.value),
    value,
    selectOption,
  );

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={keys.onKeyDown}
      className={cn(
        "flex shrink-0 items-center bg-ink-fill p-0.5",
        compact ? "h-8 rounded-md coarse:h-11" : "rounded-lg",
        !fill && "self-center",
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        const Icon = option.icon;
        const button = (
          <button
            key={option.tooltip ? undefined : option.value}
            type="button"
            role="tab"
            data-tab-value={option.value}
            aria-label={option.ariaLabel}
            aria-selected={active}
            tabIndex={keys.tabIndex(option.value)}
            disabled={option.disabled}
            onClick={() => {
              if (props.allowDeselect && active) {
                props.onChange(null);
              } else {
                props.onChange(option.value);
              }
            }}
            className={cn(
              "focus-ring inline-flex shrink-0 items-center justify-center rounded-md font-medium transition-colors",
              compact
                ? "size-7 coarse:size-10"
                : cn("h-7 gap-1.5 px-2.5 coarse:h-11 coarse:px-3.5", role.row),
              fill && "flex-1",
              active
                ? tone === "flat"
                  ? "bg-ink-fill-strong text-foreground"
                  : "bg-background text-foreground shadow-raise dark:bg-ink-fill-strong"
                : cn(role.secondary, "hover:text-foreground"),
              option.disabled && "cursor-not-allowed opacity-50 hover:text-muted-foreground",
            )}
          >
            {Icon ? <Icon aria-hidden className={compact ? "size-4" : "size-3.5"} /> : null}
            {option.label}
          </button>
        );
        if (!option.tooltip) return button;
        return (
          <Tooltip key={option.value}>
            <TooltipTrigger asChild>
              {option.disabled ? (
                <span className={cn("inline-flex", fill && "flex-1")}>{button}</span>
              ) : (
                button
              )}
            </TooltipTrigger>
            <TooltipContent side="bottom">{option.tooltip}</TooltipContent>
          </Tooltip>
        );
      })}
    </div>
  );
}
