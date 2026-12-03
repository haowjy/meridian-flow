import type { ReactNode } from "react";
import { buttonVariants } from "@/components/ui/button";
import { ChooserMark } from "@/components/ui/marks";
import { cn } from "@/lib/utils";
import type { ComposerToolbarTriggerBinding } from "./types";

const currentValueChrome = cn(
  buttonVariants({ variant: "outline", size: null }),
  "h-8 min-h-8 max-w-[11rem] min-w-0 shrink gap-1.5 px-2.5 font-medium transition-[color,background-color,border-color,box-shadow,opacity,transform] coarse:min-h-11",
);

export type ComposerCurrentValueTriggerProps = {
  ariaLabel: string;
  children: ReactNode;
  binding: ComposerToolbarTriggerBinding;
  className?: string;
};

export function ComposerCurrentValueTrigger({
  ariaLabel,
  children,
  binding,
  className,
}: ComposerCurrentValueTriggerProps) {
  return (
    <button
      ref={binding.ref}
      {...binding.buttonProps}
      type="button"
      data-slot="composer-current-value"
      className={cn(currentValueChrome, className)}
      aria-label={ariaLabel}
    >
      <span data-slot="composer-current-value-label" className="min-w-0 truncate">
        {children}
      </span>
      <ChooserMark />
    </button>
  );
}
