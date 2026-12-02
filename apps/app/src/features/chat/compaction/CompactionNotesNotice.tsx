import { Trans } from "@lingui/react/macro";
import { FoldVertical } from "lucide-react";
import { TranscriptNotice } from "../TranscriptNotice";

export function CompactionNotesNotice() {
  return (
    <TranscriptNotice
      data-compaction-notes-notice
      mark={<FoldVertical aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      label={<Trans>Nearing chat limit. Summarizing earlier messages next.</Trans>}
    />
  );
}
