import { CircleAlert } from "lucide-react";
import { useRef } from "react";
import { useNoticeAutoDismiss } from "@/components/app/ActionNotice";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";

export type EditorNotice = { tone: "done" | "failed"; message: string };

export function EditorNoticePill({
  notice,
  onDismiss,
  noticeKey,
  className,
}: {
  notice: EditorNotice | null;
  onDismiss?: () => void;
  noticeKey?: string | number | null;
  className?: string;
}) {
  const pill = useRef<HTMLParagraphElement>(null);
  useNoticeAutoDismiss(pill, notice ? onDismiss : undefined, noticeKey ?? notice?.message);
  if (!notice) return null;

  return (
    <p
      ref={pill}
      role="status"
      data-editor-notice={notice.tone}
      className={cn(
        "surface-float flex max-w-[min(24rem,100%)] animate-in items-center gap-2 rounded-lg px-3 py-1.5 fade-in-0",
        onDismiss ? "pointer-events-auto" : "pointer-events-none",
        role.row,
        className,
      )}
    >
      {notice.tone === "failed" ? (
        <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
      ) : null}
      <span className="truncate">{notice.message}</span>
    </p>
  );
}
