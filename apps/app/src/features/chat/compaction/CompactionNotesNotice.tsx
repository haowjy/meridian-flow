import { Trans } from "@lingui/react/macro";
import { FoldVertical } from "lucide-react";

export function CompactionNotesNotice() {
  return (
    <div
      data-compaction-notes-notice
      className="flex min-w-0 items-center gap-[var(--chat-space-block)] py-[var(--chat-space-block)]"
    >
      <FoldVertical aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 text-xs text-muted-foreground">
        <Trans>Nearing chat limit. Summarizing earlier messages next.</Trans>
      </span>
    </div>
  );
}
