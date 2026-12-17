import { CircleAlert } from "lucide-react";
import { ActionNotice } from "@/components/app/ActionNotice";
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
  if (!notice) return null;

  return (
    <ActionNotice
      look="pill"
      sentence={notice.message}
      leading={
        notice.tone === "failed" ? (
          <CircleAlert aria-hidden className="size-4 shrink-0 text-destructive" />
        ) : undefined
      }
      onDismiss={onDismiss}
      autoDismiss={Boolean(onDismiss)}
      autoDismissKey={noticeKey ?? notice.message}
      data-editor-notice={notice.tone}
      className={cn("animate-in fade-in-0", className)}
    />
  );
}
