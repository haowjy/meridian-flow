import type { ComponentProps, ReactNode } from "react";

import { IconButton } from "@/components/ui/icon-button";
import { ReasonLines, ReasonTooltip } from "../../chrome/ReasonTooltip";

export type ToolbarButtonProps = Omit<
  ComponentProps<typeof IconButton>,
  "variant" | "size" | "label" | "tooltip" | "aria-pressed" | "aria-disabled"
> & {
  label: string;
  blockedReason?: string | null;
  active?: boolean;
  onPress?: () => void;
  children: ReactNode;
};

export function ToolbarControlTooltip({
  label,
  blockedReason,
  children,
}: {
  label: string;
  blockedReason?: string | null;
  children: ReactNode;
}) {
  return (
    <ReasonTooltip name={label} reason={blockedReason} side="bottom">
      {children}
    </ReasonTooltip>
  );
}

export function ToolbarButton({
  label,
  blockedReason,
  active = false,
  onPress,
  onClick,
  className,
  children,
  ...rest
}: ToolbarButtonProps) {
  const blocked = Boolean(blockedReason);

  return (
    <IconButton
      {...rest}
      type="button"
      variant="quiet"
      size="xs"
      label={label}
      tooltip={<ReasonLines name={label} reason={blockedReason} />}
      tooltipSide="bottom"
      tooltipContentProps={{ className: "max-w-56" }}
      aria-pressed={active || undefined}
      aria-disabled={blocked || undefined}
      className={className}
      onClick={(event) => {
        if (blocked) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
        onPress?.();
      }}
    >
      {children}
    </IconButton>
  );
}
