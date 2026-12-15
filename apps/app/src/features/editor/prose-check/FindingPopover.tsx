import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Editor } from "@tiptap/core";
import { useCallback } from "react";
import { Button } from "@/components/ui/button";
import type { FlaggedSpan, ParagraphCheckResult } from "@/core/prose-check";
import { cn } from "@/lib/utils";
import { EditorPopover } from "../chrome";

export type ActiveFindingPopover = {
  blockId: string;
  paragraphNumber: number;
  result: ParagraphCheckResult;
  finding: FlaggedSpan | null;
  /** The underline or gutter score it opened from, re-measured as the manuscript scrolls. */
  anchorSelector: string;
};

type FindingPopoverProps = {
  editor: Editor | null;
  popover: ActiveFindingPopover;
  backend: "gpu" | "cpu" | null;
  onAskAi: () => void;
  onIgnore: () => void;
  onClose: () => void;
};

export function FindingPopover({
  editor,
  popover,
  backend,
  onAskAi,
  onIgnore,
  onClose,
}: FindingPopoverProps) {
  const { anchorSelector } = popover;
  const anchorRect = useCallback(() => {
    if (!editor || editor.isDestroyed) return null;
    return editor.view.dom.querySelector(anchorSelector)?.getBoundingClientRect() ?? null;
  }, [editor, anchorSelector]);

  const meld = popover.result.meld;
  const pct = Math.round((meld?.pAi ?? 0) * 100);
  const isHigh = meld?.band === "high";
  const isCpuTruncated = Boolean(meld?.truncated && backend === "cpu");
  const title = popover.finding
    ? popover.finding.label
    : isHigh
      ? t`High phrasing signal`
      : t`Elevated paragraph signal`;
  const hasIgnoreTarget = Boolean(popover.finding || popover.result.findings.length > 0);

  return (
    <EditorPopover
      editor={editor}
      id="prose-check-finding"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      anchorRect={anchorRect}
      align="start"
      side="bottom"
      className="flex w-[296px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border-border-subtle bg-card px-3 py-2.5 text-left shadow-float"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-foreground">{title}</span>
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
            isHigh ? "bg-destructive-tint text-cinnabar" : "bg-warning-tint text-warning-ink",
          )}
        >
          {pct}%
        </span>
      </div>

      <p className="m-0 text-xs leading-relaxed text-muted-foreground">
        {popover.finding ? (
          <Trans>
            Local detector flagged this phrasing in a paragraph scoring {pct}%. Re-read in context
            to judge whether it reads stiff.
          </Trans>
        ) : (
          <Trans>Paragraph scored {pct}%. Formal or descriptive human prose can land here.</Trans>
        )}
      </p>

      <p className="m-0 text-[11px] text-muted-foreground">
        {isCpuTruncated ? (
          <Trans>Preliminary signal only, not a verdict. First ~200 words scored on CPU.</Trans>
        ) : (
          <Trans>Preliminary signal only, not a verdict.</Trans>
        )}
      </p>

      <div className="flex items-center gap-1.5 pt-1">
        <Button size="xs" onClick={onAskAi}>
          <Trans>Ask AI</Trans>
        </Button>
        {hasIgnoreTarget ? (
          <Button variant="quiet" size="xs" onClick={onIgnore}>
            <Trans>Ignore</Trans>
          </Button>
        ) : null}
        <Button variant="quiet" size="xs" className="ml-auto" onClick={onClose}>
          <Trans>Close</Trans>
        </Button>
      </div>
    </EditorPopover>
  );
}
