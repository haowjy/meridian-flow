import type * as React from "react";

import { cn } from "@/lib/utils";

export function ToolbarDivider({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      aria-hidden
      data-slot="toolbar-divider"
      className={cn("mx-1 h-3.5 w-px shrink-0 bg-border-subtle", className)}
      {...props}
    />
  );
}
