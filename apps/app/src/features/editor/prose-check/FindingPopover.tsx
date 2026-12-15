import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FlaggedSpan, ParagraphCheckResult } from "@/core/prose-check";
import { cn } from "@/lib/utils";

export type ActiveFindingPopover = {
  blockId: string;
  paragraphNumber: number;
  result: ParagraphCheckResult;
  finding: FlaggedSpan | null;
  anchorRect: DOMRect;
};

type FindingPopoverProps = {
  popover: ActiveFindingPopover;
  backend: "gpu" | "cpu" | null;
  scrollContainer: HTMLDivElement | null;
  onAskAi: () => void;
  onIgnore: () => void;
  onClose: () => void;
};

const POPOVER_WIDTH = 296;
const EDGE_PAD = 16;
const VERTICAL_GAP = 6;

export function FindingPopover({
  popover,
  backend,
  scrollContainer,
  onAskAi,
  onIgnore,
  onClose,
}: FindingPopoverProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!scrollContainer) return;
    const containerRect = scrollContainer.getBoundingClientRect();
    const anchor = popover.anchorRect;
    const popHeight = ref.current?.offsetHeight ?? 156;

    const rawLeft = anchor.left - containerRect.left;
    const maxLeft = Math.max(EDGE_PAD, scrollContainer.clientWidth - POPOVER_WIDTH - EDGE_PAD);
    const left = Math.max(EDGE_PAD, Math.min(rawLeft, maxLeft));

    const belowTop = anchor.bottom - containerRect.top + scrollContainer.scrollTop + VERTICAL_GAP;
    const fitsBelow = anchor.bottom + VERTICAL_GAP + popHeight <= containerRect.bottom - EDGE_PAD;
    const aboveTop =
      anchor.top - containerRect.top + scrollContainer.scrollTop - popHeight - VERTICAL_GAP;
    const top = fitsBelow || aboveTop < EDGE_PAD ? belowTop : aboveTop;

    setCoords({ top, left });
  }, [popover.anchorRect, scrollContainer]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (ref.current?.contains(target)) return;
      if (
        target instanceof Element &&
        (target.closest("[data-prose-check-finding]") ||
          target.closest("[data-prose-check-gutter]"))
      ) {
        return;
      }
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [onClose]);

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
    <div
      ref={ref}
      role="dialog"
      aria-label={t`Finding details`}
      data-prose-check-popover
      style={{
        position: "absolute",
        top: coords?.top ?? 0,
        left: coords?.left ?? EDGE_PAD,
        width: POPOVER_WIDTH,
        visibility: coords ? "visible" : "hidden",
      }}
      className="z-40 flex max-w-[calc(100%-2rem)] flex-col gap-2 rounded-lg border border-border-subtle bg-card px-3 py-2.5 text-left shadow-float"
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
    </div>
  );
}
