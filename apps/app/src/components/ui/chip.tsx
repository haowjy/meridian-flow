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
        state: "h-5.5 gap-1.5 rounded-md border px-1.5 transition-colors",
        count: "min-w-5 justify-center rounded-full px-1.5 tabular-nums",
        label:
          "min-w-0 max-w-full shrink rounded-full border border-border-subtle bg-ink-fill px-2 py-px text-muted-foreground",
        badge:
          "h-4 min-w-4 justify-center rounded-full bg-primary px-1 text-primary-foreground tabular-nums leading-none",
      },
      tone: {
        neutral: "border-border-subtle text-muted-foreground",
        jade: "border-primary/40 bg-primary/12 text-jade-text",
        warning: "border-warning/40 bg-warning-tint text-warning-ink",
        destructive: "border-destructive/40 bg-destructive/12 text-destructive",
      },
      dashed: { true: "border-dashed border-border", false: "" },
    },
    compoundVariants: [{ kind: "count", tone: "neutral", className: "bg-ink-fill" }],
    defaultVariants: { kind: "state", tone: "neutral", dashed: false },
  },
);

export type ChipProps = React.ComponentProps<"span"> &
  VariantProps<typeof chipVariants> & {
    asChild?: boolean;
    onRemove?: () => void;
    removeLabel?: string;
    removeDisabled?: boolean;
  };

export function Chip({
  className,
  kind,
  tone,
  dashed,
  asChild = false,
  onRemove,
  removeLabel,
  removeDisabled,
  children,
  ...props
}: ChipProps) {
  const classes = cn(
    chipVariants({ kind, tone: kind === "label" || kind === "badge" ? null : tone, dashed }),
    !asChild && Boolean(onRemove) && "gap-1 pr-1",
    className,
  );
  if (asChild) {
    return (
      <Slot.Root data-slot="chip" className={classes} {...props}>
        {children}
      </Slot.Root>
    );
  }
  return (
    <span data-slot="chip" className={classes} {...props}>
      {children}
      {onRemove ? (
        <button
          type="button"
          disabled={removeDisabled}
          aria-label={removeLabel}
          onClick={onRemove}
          className="focus-ring grid size-4 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        >
          <X aria-hidden className="size-3" />
        </button>
      ) : null}
    </span>
  );
}
