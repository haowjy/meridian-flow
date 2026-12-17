import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PendingLabel({
  pending,
  idle,
  busy,
  className,
}: {
  pending: boolean;
  idle: ReactNode;
  busy: ReactNode;
  className?: string;
}) {
  return (
    <span className={cn("grid min-w-0", className)}>
      <span
        aria-hidden={pending}
        className={cn("col-start-1 row-start-1 truncate", pending && "invisible")}
      >
        {idle}
      </span>
      <span
        aria-hidden={!pending}
        className={cn("col-start-1 row-start-1 truncate", !pending && "invisible")}
      >
        {busy}
      </span>
    </span>
  );
}
