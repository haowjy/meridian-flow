import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "@/lib/utils";

export type TranscriptNoticeProps = {
  mark: ReactNode;
  label: ReactNode;
  children?: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "children">;

export function TranscriptNotice({
  mark,
  label,
  children,
  className,
  ...rest
}: TranscriptNoticeProps) {
  return (
    <div
      {...rest}
      className={cn(
        "flex min-h-[calc(var(--control-dense)+var(--chat-space-block)*2)] min-w-0 flex-wrap items-center gap-x-[var(--chat-space-block)] gap-y-[var(--chat-space-inline)] py-[var(--chat-space-block)]",
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-[var(--chat-space-block)]">
        {mark}
        <span className="min-w-0 text-xs text-muted-foreground">{label}</span>
      </span>
      {children}
    </div>
  );
}
