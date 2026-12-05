import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function Avatar({
  size = "md",
  children,
  className,
}: {
  size?: "sm" | "md";
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-full border border-border-subtle bg-paper font-medium text-foreground",
        size === "sm" ? "size-5 text-[11px]" : "size-6 text-xs",
        className,
      )}
      aria-hidden
    >
      {children}
    </span>
  );
}
