import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Switch } from "@/components/ui/switch";
import {
  type DocumentCheck,
  downloadProgress,
  type FlaggedSpan,
  type LocalDetector,
  MELD_DOWNLOAD_MB,
  MELD_MIN_FREE_GB,
  type ParagraphCheckResult,
  toMegabytes,
} from "@/core/prose-check";
import { cn } from "@/lib/utils";
import { ExperimentalTag } from "./ExperimentalTag";
import type { ExtractedBlock } from "./extract-blocks";
import type { FindingSnippet } from "./finding-snippets";
import { useHoverOpen } from "./useHoverOpen";

const downloadMb = MELD_DOWNLOAD_MB;
const minFreeGb = MELD_MIN_FREE_GB;

export type ElevatedParagraphItem = {
  block: ExtractedBlock;
  result: ParagraphCheckResult;
  /** The paragraph's strongest finding: the row shows it and jumps to it. */
  finding: FlaggedSpan | undefined;
  snippet: FindingSnippet;
  pct: number;
  band: "high" | "moderate";
};

export type PendingParagraphItem = {
  block: ExtractedBlock;
  status: "scoring" | "queued";
  snippet: FindingSnippet;
};

export type FindingListView = {
  band: ElevatedParagraphItem["band"] | null;
  sort: "order" | "score";
};

/** Score sort compares the whole percent shown on each row, then document order. */
function arrangeFindings(
  items: readonly ElevatedParagraphItem[],
  view: FindingListView,
): ElevatedParagraphItem[] {
  const kept = view.band ? items.filter((item) => item.band === view.band) : [...items];
  if (view.sort === "score") {
    kept.sort((a, b) => b.pct - a.pct || a.block.paragraphNumber - b.block.paragraphNumber);
  }
  return kept;
}

type AiCheckBubbleProps = {
  detector: LocalDetector;
  documentCheck: DocumentCheck;
  elevated: readonly ElevatedParagraphItem[];
  pending: readonly PendingParagraphItem[];
  highCount: number;
  moderateCount: number;
  ignoredCount: number;
  showInText: boolean;
  onShowInTextChange: (next: boolean) => void;
  listView: FindingListView;
  onListViewChange: (next: FindingListView) => void;
  onJumpToParagraph: (blockId: string, finding?: FlaggedSpan) => void;
  onSendFindings: (items: readonly ElevatedParagraphItem[]) => void;
  onIgnoreFindings: (items: readonly ElevatedParagraphItem[]) => void;
  onIgnoreParagraph: (blockId: string) => void;
  onRestoreIgnored: () => void;
  onOpenSettings: () => void;
};

export function AiCheckBubble({
  detector,
  documentCheck,
  elevated,
  pending,
  highCount,
  moderateCount,
  ignoredCount,
  showInText,
  onShowInTextChange,
  listView,
  onListViewChange,
  onJumpToParagraph,
  onSendFindings,
  onIgnoreFindings,
  onIgnoreParagraph,
  onRestoreIgnored,
  onOpenSettings,
}: AiCheckBubbleProps) {
  const { state } = detector;
  const effectiveBand =
    (listView.band === "high" && highCount === 0) ||
    (listView.band === "moderate" && moderateCount === 0)
      ? null
      : listView.band;
  const effectiveView: FindingListView =
    effectiveBand === listView.band ? listView : { ...listView, band: effectiveBand };
  const shown = arrangeFindings(elevated, effectiveView);
  const actionRow =
    shown.length > 0 ? (
      <div className="flex items-center gap-1.5">
        <Button size="xs" className="min-w-0 flex-1" onClick={() => onSendFindings(shown)}>
          <SendLabel count={shown.length} band={effectiveBand} />
        </Button>
        <Button
          variant="quiet"
          size="xs"
          className="shrink-0"
          onClick={() => onIgnoreFindings(shown)}
        >
          <IgnoreLabel count={shown.length} band={effectiveBand} />
        </Button>
      </div>
    ) : null;

  if (state.kind === "unsupported") return null;

  const settingsButton = (
    <Button variant="quiet" size="meta" onClick={onOpenSettings}>
      <Trans>Settings</Trans>
    </Button>
  );

  // 1. Not downloaded (with or without lastError)
  if (state.kind === "not_downloaded") {
    if (state.lastError) {
      const isStorage = state.lastError === "storage";
      return (
        <StatusBubble
          right={settingsButton}
          heading={isStorage ? <Trans>Not enough space</Trans> : <Trans>Couldn’t download</Trans>}
          detail={isStorage ? <Trans>Free about {minFreeGb} GB, then retry.</Trans> : undefined}
          bold
          action={
            <Button
              variant={isStorage ? "ghost" : "default"}
              size="xs"
              onClick={() => detector.retry()}
            >
              <Trans>Retry</Trans>
            </Button>
          }
        />
      );
    }

    return (
      <StatusBubble
        subtitle={<Trans>Flags paragraphs that may read as AI-written</Trans>}
        heading={<Trans>{downloadMb} MB download</Trans>}
        action={
          <Button size="xs" onClick={() => detector.download()}>
            <Trans>Download</Trans>
          </Button>
        }
      />
    );
  }

  // 2. Downloading
  if (state.kind === "downloading") {
    const receivedMb = toMegabytes(state.receivedBytes);
    const totalMb = Math.max(1, toMegabytes(state.totalBytes));
    const pct = downloadProgress(state.receivedBytes, state.totalBytes);
    return (
      <StatusBubble
        subtitle={<Trans>Flags paragraphs that may read as AI-written</Trans>}
        heading={
          <span className="tabular-nums">
            <Trans>
              Downloading {receivedMb} of {totalMb} MB
            </Trans>
          </span>
        }
        action={
          <Button variant="quiet" size="xs" onClick={() => detector.cancelDownload()}>
            <Trans>Cancel</Trans>
          </Button>
        }
        footer={<Progress value={pct} label={t`Downloading AI check`} className="w-full" />}
      />
    );
  }

  // 3. Turned off (cached on device)
  if (!state.enabled) {
    return (
      <StatusBubble
        right={settingsButton}
        heading={<Trans>Turned off</Trans>}
        action={
          <Button size="xs" onClick={() => detector.setEnabled(true)}>
            <Trans>Turn on</Trans>
          </Button>
        }
      />
    );
  }

  // 4. Stopped after runtime/memory error
  if (state.runtime === "unavailable") {
    return (
      <StatusBubble
        right={settingsButton}
        heading={<Trans>Stopped after an error</Trans>}
        action={
          <Button size="xs" onClick={() => detector.retry()}>
            <Trans>Retry</Trans>
          </Button>
        }
      />
    );
  }

  // 5. Scanning, Paused, or Ready
  const scanStatus =
    documentCheck.status.kind === "scanning" || documentCheck.status.kind === "paused"
      ? documentCheck.status
      : null;
  const isPaused = scanStatus?.kind === "paused";
  const scanPct =
    scanStatus && scanStatus.total > 0
      ? Math.min(100, Math.round((scanStatus.done / scanStatus.total) * 100))
      : 0;
  const nextPending = scanStatus ? (pending[0] ?? null) : null;

  return (
    <BubbleFrame>
      {scanStatus ? (
        <>
          <BubbleHeader
            title={isPaused ? <Trans>AI check paused</Trans> : <Trans>Checking</Trans>}
            subtitle={
              <span className="tabular-nums">
                <Trans>
                  {scanStatus.done} of {scanStatus.total} paragraphs
                </Trans>
              </span>
            }
            right={
              <Button
                variant="quiet"
                size="meta"
                onClick={() => (isPaused ? documentCheck.resume() : documentCheck.pause())}
              >
                {isPaused ? <Trans>Resume</Trans> : <Trans>Pause</Trans>}
              </Button>
            }
          />
          <Progress value={scanPct} label={t`Paragraphs checked`} className="w-full" />
        </>
      ) : (
        <BubbleHeader title={<Trans>AI check</Trans>} right={settingsButton} />
      )}

      {elevated.length > 0 ? (
        <>
          <div className="flex items-stretch gap-1 rounded-md bg-ink-fill p-1 text-xs">
            <BandFilter
              count={highCount}
              label={<Trans>High (80%+)</Trans>}
              countClass="text-cinnabar"
              active={effectiveBand === "high"}
              onToggle={() =>
                onListViewChange({ ...listView, band: effectiveBand === "high" ? null : "high" })
              }
            />
            <BandFilter
              count={moderateCount}
              label={<Trans>Medium (50–79%)</Trans>}
              countClass="text-warning-ink"
              active={effectiveBand === "moderate"}
              onToggle={() =>
                onListViewChange({
                  ...listView,
                  band: effectiveBand === "moderate" ? null : "moderate",
                })
              }
            />
          </div>

          <SegmentedTabs
            label={t`Sort flagged paragraphs`}
            fill
            value={listView.sort}
            onChange={(sort) => onListViewChange({ ...listView, sort })}
            options={[
              { value: "order", label: <Trans>In order</Trans> },
              { value: "score", label: <Trans>By score</Trans> },
            ]}
          />
        </>
      ) : null}

      {elevated.length > 0 || nextPending ? (
        <div className="-mx-1 flex min-h-0 max-h-[13.5rem] flex-col gap-0.5 overflow-y-auto px-1">
          {shown.map((item) => (
            <FindingJumpRow
              key={item.block.blockId}
              snippet={item.snippet}
              badge={`${item.pct}%`}
              band={item.band}
              onClick={() => onJumpToParagraph(item.block.blockId, item.finding)}
              onIgnore={() => onIgnoreParagraph(item.block.blockId)}
            />
          ))}
          {nextPending ? (
            <FindingJumpRow
              snippet={nextPending.snippet}
              meta={isPaused ? <Trans>Paused</Trans> : <Trans>Checking next</Trans>}
              badge="…"
              band="pending"
              onClick={() => onJumpToParagraph(nextPending.block.blockId)}
            />
          ) : null}
        </div>
      ) : !scanStatus ? (
        <p className="rounded-md bg-ink-fill px-2.5 py-2 text-xs text-muted-foreground">
          <Trans>Nothing flagged.</Trans>
        </p>
      ) : null}

      <IgnoredRow count={ignoredCount} onRestore={onRestoreIgnored} />

      <ShowInTextRow checked={showInText} onCheckedChange={onShowInTextChange} />

      {actionRow}
    </BubbleFrame>
  );
}

function SendLabel({ count, band }: { count: number; band: FindingListView["band"] }) {
  if (band === "high") return <Trans>Ask AI about {count} high</Trans>;
  if (band === "moderate") return <Trans>Ask AI about {count} medium</Trans>;
  return <Trans>Ask AI about all {count}</Trans>;
}

function IgnoreLabel({ count, band }: { count: number; band: FindingListView["band"] }) {
  if (band === "high") return <Trans>Ignore {count} high</Trans>;
  if (band === "moderate") return <Trans>Ignore {count} medium</Trans>;
  return <Trans>Ignore all {count}</Trans>;
}

function IgnoredRow({ count, onRestore }: { count: number; onRestore: () => void }) {
  if (count <= 0) return null;
  return (
    <div className="flex items-center justify-between text-xs text-muted-foreground">
      <span className="tabular-nums">
        <Trans>{count} ignored</Trans>
      </span>
      <Button variant="quiet" size="meta" className="-mr-2" onClick={onRestore}>
        <Trans>Restore</Trans>
      </Button>
    </div>
  );
}

function BandFilter({
  count,
  label,
  countClass,
  active,
  onToggle,
}: {
  count: number;
  label: React.ReactNode;
  countClass: string;
  active: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={count === 0}
      onClick={onToggle}
      className={cn(
        "focus-ring flex flex-1 flex-col rounded px-1.5 py-1 text-left transition-colors hover:bg-card/60 disabled:opacity-50",
        active && "bg-card shadow-sm ring-1 ring-border",
      )}
    >
      <span className={cn("font-semibold tabular-nums", countClass)}>{count}</span>
      <span className="text-[11px] text-muted-foreground">{label}</span>
    </button>
  );
}

function StatusBubble({
  subtitle,
  right,
  heading,
  detail,
  bold,
  action,
  footer,
}: {
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  heading: React.ReactNode;
  detail?: React.ReactNode;
  bold?: boolean;
  action: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <BubbleFrame>
      <BubbleHeader title={<Trans>AI check</Trans>} subtitle={subtitle} right={right} />
      <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className={cn("text-xs text-foreground", bold && "font-semibold")}>{heading}</div>
            {detail ? (
              <div className="mt-0.5 text-[11px] text-muted-foreground">{detail}</div>
            ) : null}
          </div>
          {action}
        </div>
        {footer}
      </div>
    </BubbleFrame>
  );
}

function BubbleFrame({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="dialog"
      aria-label={t`AI check summary`}
      className="flex max-h-[calc(100dvh-7rem)] w-[312px] max-w-[calc(100vw-2rem)] flex-col gap-2.5 overscroll-contain rounded-xl border border-border-subtle bg-card p-3 text-left text-foreground shadow-float"
    >
      {children}
    </div>
  );
}

const MELD_PAPER_URL = "https://arxiv.org/abs/2605.06903";
const MELD_MODEL_URL = "https://huggingface.co/odeveloper/meld";

function BubbleHeader({
  title,
  subtitle,
  right,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="relative flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1 text-[13px] font-semibold leading-snug text-foreground">
          {title}
          <ExperimentalTag />
          <AboutAiCheck />
        </div>
        {subtitle ? (
          <div className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{subtitle}</div>
        ) : null}
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

/**
 * The card is a DOM child of the bubble, not a portal: the bubble closes on pointerleave,
 * and moving onto a portalled card would count as leaving it.
 */
function AboutAiCheck() {
  const hover = useHoverOpen();
  const [openAbove, setOpenAbove] = useState(false);
  const rootRef = useRef<HTMLSpanElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  const openCard = () => {
    const rect = buttonRef.current?.getBoundingClientRect();
    setOpenAbove(Boolean(rect && window.innerHeight - rect.bottom < 160));
    hover.openNow();
  };

  useEffect(() => {
    if (!hover.open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.stopImmediatePropagation();
      const focusInside = rootRef.current?.contains(document.activeElement) ?? false;
      hover.closeNow();
      if (focusInside) buttonRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [hover.open, hover.closeNow]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hover over the icon or the card keeps it open; the button handles keyboard and click.
    <span
      ref={rootRef}
      onPointerEnter={openCard}
      onPointerLeave={hover.scheduleClose}
      onFocus={openCard}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hover.scheduleClose();
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        aria-label={t`About AI check`}
        aria-expanded={hover.open}
        onClick={() => (hover.open ? hover.closeNow() : openCard())}
        className={cn(
          "focus-ring inline-flex size-5 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground",
          hover.open && "bg-ink-fill text-foreground",
        )}
      >
        <Info className="size-3.5" aria-hidden />
      </button>
      {hover.open ? (
        <div
          className={cn(
            "absolute right-0 left-0 z-10 flex flex-col gap-1.5 rounded-lg border border-border-subtle bg-card px-2.5 py-2 text-[11.5px] font-normal leading-relaxed text-muted-foreground shadow-float",
            openAbove ? "bottom-full mb-1.5" : "top-full mt-1",
          )}
        >
          <p className="m-0">
            <Trans>
              Checks paragraphs of 40 words or more and underlines phrases that may read as
              AI-written. Human writing can score high too: a flag is a reason to re-read, not a
              verdict.
            </Trans>
          </p>
          <p className="m-0">
            <Trans>
              Currently uses MELD (
              <a
                href={MELD_PAPER_URL}
                target="_blank"
                rel="noreferrer"
                className="focus-ring rounded text-foreground underline underline-offset-2"
              >
                paper
              </a>
              ,{" "}
              <a
                href={MELD_MODEL_URL}
                target="_blank"
                rel="noreferrer"
                className="focus-ring rounded text-foreground underline underline-offset-2"
              >
                model
              </a>
              ).
            </Trans>
          </p>
        </div>
      ) : null}
    </span>
  );
}

function FindingJumpRow({
  snippet,
  meta,
  badge,
  band,
  onClick,
  onIgnore,
}: {
  snippet: FindingSnippet;
  meta?: React.ReactNode;
  badge: string;
  band: "high" | "moderate" | "pending";
  onClick: () => void;
  onIgnore?: () => void;
}) {
  return (
    <div className="group flex items-start gap-1.5 rounded-md px-2 py-1.5 transition-colors hover:bg-ink-fill">
      <button
        type="button"
        onClick={onClick}
        className="focus-ring min-w-0 flex-1 self-stretch rounded text-left"
      >
        <div className="text-xs leading-[1.6] text-muted-foreground">
          {snippet.before}
          {snippet.phrase ? (
            <span
              className={cn(
                "prose-check-squiggle text-foreground",
                band === "high" ? "prose-check-squiggle-high" : "prose-check-squiggle-moderate",
              )}
            >
              {snippet.phrase}
            </span>
          ) : null}
          {snippet.after}
        </div>
        {meta ? <div className="mt-0.5 text-[11px] text-muted-foreground">{meta}</div> : null}
      </button>
      <div className="grid shrink-0 place-items-center justify-items-end">
        <span
          className={cn(
            "col-start-1 row-start-1 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
            onIgnore && "group-focus-within:invisible group-hover:invisible",
            band === "high" && "bg-destructive-tint text-cinnabar",
            band === "moderate" && "bg-warning-tint text-warning-ink",
            band === "pending" && "bg-ink-fill text-muted-foreground",
          )}
        >
          {badge}
        </span>
        {onIgnore ? (
          <Button
            variant="quiet"
            size="meta"
            onClick={onIgnore}
            className="pointer-events-none col-start-1 row-start-1 -my-0.5 -mr-1 opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100"
          >
            <Trans>Ignore</Trans>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

function ShowInTextRow({
  checked,
  onCheckedChange,
}: {
  checked: boolean;
  onCheckedChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between border-t border-border-subtle pt-2 text-xs text-foreground">
      <span>
        <Trans>Show in text</Trans>
      </span>
      <Switch checked={checked} onCheckedChange={onCheckedChange} aria-label={t`Show in text`} />
    </div>
  );
}
