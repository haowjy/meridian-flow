import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Switch } from "@/components/ui/switch";
import {
  type DocumentCheck,
  type LocalDetector,
  MELD_DOWNLOAD_MB,
  MELD_MIN_FREE_GB,
  type ParagraphCheckResult,
  toMegabytes,
} from "@/core/prose-check";
import { cn } from "@/lib/utils";
import type { ExtractedBlock } from "./extract-blocks";

const downloadMb = MELD_DOWNLOAD_MB;
const minFreeGb = MELD_MIN_FREE_GB;

export type ElevatedParagraphItem = {
  block: ExtractedBlock;
  result: ParagraphCheckResult;
  snippet: string;
  pct: number;
  band: "high" | "moderate";
};

export type PendingParagraphItem = {
  block: ExtractedBlock;
  status: "scoring" | "queued";
  snippet: string;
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
  onJumpToParagraph: (blockId: string) => void;
  onSendFindings: (items: readonly ElevatedParagraphItem[]) => void;
  onIgnoreFindings: (items: readonly ElevatedParagraphItem[]) => void;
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

  // 1. Not downloaded (with or without lastError)
  if (state.kind === "not_downloaded") {
    if (state.lastError) {
      const isStorage = state.lastError === "storage";
      return (
        <BubbleFrame>
          <BubbleHeader
            title={<Trans>AI check</Trans>}
            right={
              <Button variant="quiet" size="meta" onClick={onOpenSettings}>
                <Trans>Settings</Trans>
              </Button>
            }
          />
          <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground">
                  {isStorage ? <Trans>Not enough space</Trans> : <Trans>Couldn’t download</Trans>}
                </div>
                {isStorage ? (
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    <Trans>Free about {minFreeGb} GB, then retry.</Trans>
                  </div>
                ) : null}
              </div>
              <Button
                variant={isStorage ? "ghost" : "default"}
                size="xs"
                onClick={() => detector.retry()}
              >
                <Trans>Retry</Trans>
              </Button>
            </div>
          </div>
        </BubbleFrame>
      );
    }

    return (
      <BubbleFrame>
        <BubbleHeader
          title={<Trans>AI check</Trans>}
          subtitle={<Trans>Flags paragraphs that may read as AI-written</Trans>}
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-foreground">
                <Trans>{downloadMb} MB download</Trans>
              </div>
            </div>
            <Button size="xs" onClick={() => detector.download()}>
              <Trans>Download</Trans>
            </Button>
          </div>
        </div>
      </BubbleFrame>
    );
  }

  // 2. Downloading
  if (state.kind === "downloading") {
    const receivedMb = toMegabytes(state.receivedBytes);
    const totalMb = Math.max(1, toMegabytes(state.totalBytes));
    const pct = Math.min(
      100,
      Math.max(0, Math.round((state.receivedBytes / Math.max(1, state.totalBytes)) * 100)),
    );

    return (
      <BubbleFrame>
        <BubbleHeader
          title={<Trans>AI check</Trans>}
          subtitle={<Trans>Flags paragraphs that may read as AI-written</Trans>}
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs tabular-nums text-foreground">
                <Trans>
                  Downloading {receivedMb} of {totalMb} MB
                </Trans>
              </div>
            </div>
            <Button variant="quiet" size="xs" onClick={() => detector.cancelDownload()}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
          <Progress value={pct} label={t`Downloading AI check`} className="w-full" />
        </div>
      </BubbleFrame>
    );
  }

  // 3. Turned off (cached on device)
  if (!state.enabled) {
    return (
      <BubbleFrame>
        <BubbleHeader
          title={<Trans>AI check</Trans>}
          right={
            <Button variant="quiet" size="meta" onClick={onOpenSettings}>
              <Trans>Settings</Trans>
            </Button>
          }
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-foreground">
                <Trans>Turned off</Trans>
              </div>
            </div>
            <Button size="xs" onClick={() => detector.setEnabled(true)}>
              <Trans>Turn on</Trans>
            </Button>
          </div>
        </div>
      </BubbleFrame>
    );
  }

  // 4. Stopped after runtime/memory error
  if (state.runtime === "unavailable") {
    return (
      <BubbleFrame>
        <BubbleHeader
          title={<Trans>AI check</Trans>}
          right={
            <Button variant="quiet" size="meta" onClick={onOpenSettings}>
              <Trans>Settings</Trans>
            </Button>
          }
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs text-foreground">
                <Trans>Stopped after an error</Trans>
              </div>
            </div>
            <Button size="xs" onClick={() => detector.retry()}>
              <Trans>Retry</Trans>
            </Button>
          </div>
        </div>
      </BubbleFrame>
    );
  }

  // 5. Scanning or Paused (CPU / background progress)
  if (documentCheck.status.kind === "scanning" || documentCheck.status.kind === "paused") {
    const isPaused = documentCheck.status.kind === "paused";
    const { done, total } = documentCheck.status;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const nextPending = pending[0] ?? null;

    return (
      <BubbleFrame>
        <BubbleHeader
          title={isPaused ? <Trans>AI check paused</Trans> : <Trans>Checking</Trans>}
          subtitle={
            <span className="tabular-nums">
              <Trans>
                {done} of {total} paragraphs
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

        <Progress value={pct} label={t`Paragraphs checked`} className="w-full" />

        {elevated.length > 0 || nextPending ? (
          <div className="-mx-1 flex max-h-[13.5rem] flex-col gap-0.5 overflow-y-auto px-1">
            {shown.map((item) => (
              <FindingJumpRow
                key={item.block.blockId}
                snippet={item.snippet}
                meta={<Trans>Paragraph {item.block.paragraphNumber}</Trans>}
                badge={`${item.pct}%`}
                band={item.band}
                onClick={() => onJumpToParagraph(item.block.blockId)}
              />
            ))}
            {nextPending ? (
              <FindingJumpRow
                snippet={nextPending.snippet}
                meta={
                  isPaused ? (
                    <Trans>Paragraph {nextPending.block.paragraphNumber}, paused</Trans>
                  ) : (
                    <Trans>Paragraph {nextPending.block.paragraphNumber}, next</Trans>
                  )
                }
                badge="…"
                band="pending"
                onClick={() => onJumpToParagraph(nextPending.block.blockId)}
              />
            ) : null}
          </div>
        ) : null}

        <IgnoredRow count={ignoredCount} onRestore={onRestoreIgnored} />

        <ShowInTextRow checked={showInText} onCheckedChange={onShowInTextChange} />

        {actionRow}
      </BubbleFrame>
    );
  }

  // 6. Ready (done / idle)
  return (
    <BubbleFrame>
      <BubbleHeader
        title={<Trans>AI check</Trans>}
        right={
          <Button variant="quiet" size="meta" onClick={onOpenSettings}>
            <Trans>Settings</Trans>
          </Button>
        }
      />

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

          <div className="-mx-1 flex max-h-[13.5rem] flex-col gap-0.5 overflow-y-auto px-1">
            {shown.map((item) => (
              <FindingJumpRow
                key={item.block.blockId}
                snippet={item.snippet}
                meta={<Trans>Paragraph {item.block.paragraphNumber}</Trans>}
                badge={`${item.pct}%`}
                band={item.band}
                onClick={() => onJumpToParagraph(item.block.blockId)}
              />
            ))}
          </div>
        </>
      ) : (
        <p className="rounded-md bg-ink-fill px-2.5 py-2 text-xs text-muted-foreground">
          <Trans>Nothing flagged.</Trans>
        </p>
      )}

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

function BubbleFrame({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="dialog"
      aria-label={t`AI check summary`}
      className="flex w-[312px] max-w-[calc(100vw-2rem)] flex-col gap-2.5 rounded-xl border border-border-subtle bg-card p-3 text-left text-foreground shadow-float"
    >
      {children}
    </div>
  );
}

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
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-[13px] font-semibold leading-snug text-foreground">{title}</div>
        {subtitle ? (
          <div className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{subtitle}</div>
        ) : null}
      </div>
      {right ? <div className="shrink-0">{right}</div> : null}
    </div>
  );
}

function FindingJumpRow({
  snippet,
  meta,
  badge,
  band,
  onClick,
}: {
  snippet: string;
  meta: React.ReactNode;
  badge: string;
  band: "high" | "moderate" | "pending";
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="focus-ring flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-ink-fill"
    >
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs text-foreground">{snippet}</div>
        <div className="mt-0.5 text-[11px] text-muted-foreground">{meta}</div>
      </div>
      <span
        className={cn(
          "shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
          band === "high" && "bg-destructive-tint text-cinnabar",
          band === "moderate" && "bg-warning-tint text-warning-ink",
          band === "pending" && "bg-ink-fill text-muted-foreground",
        )}
      >
        {badge}
      </span>
    </button>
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
