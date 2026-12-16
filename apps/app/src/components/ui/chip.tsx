import { cva, type VariantProps } from "class-variance-authority";
import { X } from "lucide-react";
import { Slot } from "radix-ui";
import type * as React from "react";

import { cn } from "@/lib/utils";

const chipVariants = cva(
  "inline-flex shrink-0 items-center whitespace-nowrap font-medium font-sans text-xs",
  {
    variants: {
      kind: {
        state:
          "h-(--control-dense) gap-1.5 rounded-md border border-transparent px-2 transition-colors",
        count: "min-w-5 justify-center rounded-full px-1.5 tabular-nums",
        label: "min-w-0 max-w-full shrink rounded-full border px-2 py-px",
        badge:
          "h-4 min-w-4 justify-center rounded-full bg-primary px-1 text-primary-foreground tabular-nums leading-none",
      },
      tone: {
        neutral: "border-transparent bg-transparent text-muted-foreground",
        jade: "border-transparent bg-primary-tint text-jade-text",
        warning: "border-warning/40 bg-warning-tint text-warning-ink",
        destructive: "border-destructive/40 bg-destructive/12 text-destructive",
      },
      interactive: {
        true: "focus-ring cursor-pointer coarse:not-data-[touch=dense]:min-h-11",
        false: "",
      },
      dashed: { true: "border-dashed border-border", false: "" },
    },
    compoundVariants: [
      { kind: "count", tone: "neutral", className: "bg-ink-fill" },
      { kind: "label", tone: "neutral", className: "border-border-subtle bg-ink-fill" },
      {
        kind: "state",
        tone: "neutral",
        interactive: true,
        className:
          "bg-ink-fill text-foreground hover:bg-ink-fill-strong popup-open:bg-ink-fill-strong",
      },
      {
        kind: "state",
        tone: "jade",
        interactive: true,
        className: "hover:bg-primary/20 popup-open:bg-primary/20",
      },
    ],
    defaultVariants: { kind: "state", tone: "neutral", interactive: false, dashed: false },
  },
);

const CHIP_DENSE_HIT_AREA =
  "relative coarse:after:absolute coarse:after:inset-x-0 coarse:after:top-1/2 coarse:after:h-11 coarse:after:-translate-y-1/2 coarse:after:content-['']";

export type ChipProps = React.ComponentProps<"span"> &
  VariantProps<typeof chipVariants> & {
    asChild?: boolean;
    dense?: boolean;
    onRemove?: () => void;
    removeLabel?: string;
    removeDisabled?: boolean;
  };

export function Chip({
  className,
  kind,
  tone,
  interactive,
  dashed,
  asChild = false,
  dense = false,
  onRemove,
  removeLabel,
  removeDisabled,
  children,
  ...props
}: ChipProps) {
  const classes = cn(
    chipVariants({ kind, tone: kind === "badge" ? null : tone, interactive, dashed }),
    dense && interactive && CHIP_DENSE_HIT_AREA,
    !asChild && Boolean(onRemove) && "gap-1 pr-1",
    className,
  );
  const touchAttr = dense ? "dense" : undefined;
  if (asChild) {
    return (
      <Slot.Root data-slot="chip" data-touch={touchAttr} className={classes} {...props}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <span data-slot="chip" data-touch={touchAttr} className={classes} {...props}>
      {children}
      {onRemove ? (
        <button
          type="button"
          disabled={removeDisabled}
          aria-label={removeLabel}
          onClick={onRemove}
          className="focus-ring grid size-4 shrink-0 place-items-center rounded-full text-current transition-colors hover:bg-ink-fill-strong disabled:cursor-not-allowed disabled:opacity-40"
        >
          <X aria-hidden className="size-3" />
        </button>
      ) : null}
    </span>
  );
}
