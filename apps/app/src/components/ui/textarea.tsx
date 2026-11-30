import type * as React from "react";

import { cn } from "@/lib/utils";

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "flex field-sizing-content max-h-[40svh] min-h-16 w-full overflow-y-auto rounded-md border border-border bg-transparent px-3 py-2 text-base transition-colors outline-none selection:bg-primary/22 selection:text-foreground placeholder:text-muted-foreground focus-visible:border-focus disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm",
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
