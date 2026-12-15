import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  type DocumentCheck,
  type LocalDetector,
  MELD_DOWNLOAD_MB,
  type ParagraphCheckResult,
  toMegabytes,
} from "@/core/prose-check";
import { cn } from "@/lib/utils";
import type { ExtractedBlock } from "./extract-blocks";

const downloadMb = MELD_DOWNLOAD_MB;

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

type AiCheckBubbleProps = {
  detector: LocalDetector;
  documentCheck: DocumentCheck;
  elevated: readonly ElevatedParagraphItem[];
  pending: readonly PendingParagraphItem[];
  highCount: number;
  moderateCount: number;
  showInText: boolean;
  onShowInTextChange: (next: boolean) => void;
  onJumpToParagraph: (blockId: string) => void;
  onSendFindings: () => void;
  sendingFindings?: boolean;
  sendFindingsError?: string | null;
  onOpenSettings: () => void;
};

const MAX_LIST_ROWS = 4;

export function AiCheckBubble({
  detector,
  documentCheck,
  elevated,
  pending,
  highCount,
  moderateCount,
  showInText,
  onShowInTextChange,
  onJumpToParagraph,
  onSendFindings,
  sendingFindings = false,
  sendFindingsError = null,
  onOpenSettings,
}: AiCheckBubbleProps) {
  const { state } = detector;

  if (state.kind === "unsupported") return null;

  // 1. Not downloaded (with or without lastError)
  if (state.kind === "not_downloaded") {
    if (state.lastError) {
      const isStorage = state.lastError === "storage";
      return (
        <BubbleFrame>
          <BubbleHeader
            title={<Trans>AI check</Trans>}
            subtitle={<Trans>Local detector inactive</Trans>}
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
                  {isStorage ? (
                    <Trans>Not enough browser storage</Trans>
                  ) : (
                    <Trans>Couldn’t download</Trans>
                  )}
                </div>
                <div className="mt-0.5 text-[11px] text-muted-foreground">
                  {isStorage ? (
                    <Trans>
                      Free about 1.2 GB of space to download the {downloadMb} MB local detector.
                    </Trans>
                  ) : (
                    <Trans>No partial files were kept on this device.</Trans>
                  )}
                </div>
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
          subtitle={<Trans>Checks the current document locally</Trans>}
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                <Trans>Local detector</Trans>
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                <Trans>{downloadMb} MB once, stays on this device</Trans>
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
          subtitle={<Trans>Checks the current document locally</Trans>}
        />
        <div className="flex flex-col gap-2 rounded-md border border-border-subtle bg-ink-fill p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-foreground">
                <Trans>Local detector</Trans>
              </div>
              <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground">
                <Trans>
                  Downloading {receivedMb} of {totalMb} MB
                </Trans>
              </div>
            </div>
            <Button variant="quiet" size="xs" onClick={() => detector.cancelDownload()}>
              <Trans>Cancel</Trans>
            </Button>
          </div>
          <Progress value={pct} label={t`Downloading local detector`} className="w-full" />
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
          subtitle={<Trans>Local detector inactive</Trans>}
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
                <Trans>Local detector turned off</Trans>
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                <Trans>{downloadMb} MB stays cached on this device (0 MB active memory).</Trans>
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
          subtitle={<Trans>Local detector inactive</Trans>}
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
                <Trans>Local detector stopped</Trans>
              </div>
              <div className="mt-0.5 text-[11px] text-muted-foreground">
                <Trans>Ran into a runtime or memory error on this device.</Trans>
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
    const isCpu = documentCheck.backend === "cpu" || state.backend === "cpu";
    const topElevated = elevated.slice(0, MAX_LIST_ROWS - 1);
    const nextPending = pending[0] ?? null;

    return (
      <BubbleFrame>
        <BubbleHeader
          title={isPaused ? <Trans>AI check paused</Trans> : <Trans>Scoring in background</Trans>}
          subtitle={
            <span className="tabular-nums">
              {isCpu ? (
                <Trans>
                  CPU mode ({done} of {total} paragraphs)
                </Trans>
              ) : (
                <Trans>
                  {done} of {total} paragraphs
                </Trans>
              )}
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

        {topElevated.length > 0 || nextPending ? (
          <div className="flex flex-col gap-0.5">
            {topElevated.map((item) => (
              <FindingJumpRow
                key={item.block.blockId}
                snippet={item.snippet}
                meta={
                  item.band === "high" ? (
                    <Trans>Paragraph {item.block.paragraphNumber} (high phrasing signal)</Trans>
                  ) : (
                    <Trans>Paragraph {item.block.paragraphNumber} (elevated signal)</Trans>
                  )
                }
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
                    <Trans>Paragraph {nextPending.block.paragraphNumber} (paused)</Trans>
                  ) : (
                    <Trans>Paragraph {nextPending.block.paragraphNumber} (scoring next)</Trans>
                  )
                }
                badge="…"
                band="pending"
                onClick={() => onJumpToParagraph(nextPending.block.blockId)}
              />
            ) : null}
          </div>
        ) : null}

        <ShowInTextRow checked={showInText} onCheckedChange={onShowInTextChange} />

        <SendFindingsButton
          disabled={elevated.length === 0}
          sending={sendingFindings}
          error={sendFindingsError}
          onClick={onSendFindings}
        />
      </BubbleFrame>
    );
  }

  // 6. Ready (done / idle)
  const topElevated = elevated.slice(0, MAX_LIST_ROWS);

  return (
    <BubbleFrame>
      <BubbleHeader
        title={<Trans>AI check</Trans>}
        subtitle={<Trans>Preliminary phrasing signal</Trans>}
        right={
          <Button variant="quiet" size="meta" onClick={onOpenSettings}>
            <Trans>Settings</Trans>
          </Button>
        }
      />

      {elevated.length > 0 ? (
        <>
          <div className="flex items-center gap-2.5 rounded-md bg-ink-fill px-2.5 py-2 text-xs">
            <div className="flex flex-col">
              <span className="font-semibold tabular-nums text-cinnabar">{highCount}</span>
              <span className="text-[11px] text-muted-foreground">
                <Trans>High (80%+)</Trans>
              </span>
            </div>
            <div className="h-6 w-px bg-border-subtle" aria-hidden />
            <div className="flex flex-col">
              <span className="font-semibold tabular-nums text-warning-ink">{moderateCount}</span>
              <span className="text-[11px] text-muted-foreground">
                <Trans>Medium (50–79%)</Trans>
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-0.5">
            {topElevated.map((item) => (
              <FindingJumpRow
                key={item.block.blockId}
                snippet={item.snippet}
                meta={
                  item.band === "high" ? (
                    <Trans>Paragraph {item.block.paragraphNumber} (high phrasing signal)</Trans>
                  ) : (
                    <Trans>Paragraph {item.block.paragraphNumber} (elevated signal)</Trans>
                  )
                }
                badge={`${item.pct}%`}
                band={item.band}
                onClick={() => onJumpToParagraph(item.block.blockId)}
              />
            ))}
          </div>
        </>
      ) : (
        <p className="rounded-md bg-ink-fill px-2.5 py-2 text-xs text-muted-foreground">
          <Trans>No elevated passages in this document.</Trans>
        </p>
      )}

      <ShowInTextRow checked={showInText} onCheckedChange={onShowInTextChange} />

      <SendFindingsButton
        disabled={elevated.length === 0}
        sending={sendingFindings}
        error={sendFindingsError}
        onClick={onSendFindings}
      />
    </BubbleFrame>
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
  subtitle: React.ReactNode;
  right?: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-[13px] font-semibold leading-snug text-foreground">{title}</div>
        <div className="mt-0.5 text-[11.5px] leading-snug text-muted-foreground">{subtitle}</div>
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

function SendFindingsButton({
  disabled,
  sending,
  error,
  onClick,
}: {
  disabled: boolean;
  sending: boolean;
  error: string | null;
  onClick: () => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Button
        size="xs"
        className="w-full"
        disabled={disabled || sending}
        aria-busy={sending || undefined}
        onClick={onClick}
      >
        <span className="inline-grid place-items-center">
          <span className={cn("col-start-1 row-start-1", sending && "invisible")}>
            <Trans>Send findings to chat</Trans>
          </span>
          {sending ? (
            <Loader2
              className="col-start-1 row-start-1 size-3 motion-safe:animate-spin"
              aria-hidden
            />
          ) : null}
        </span>
      </Button>
      {error ? (
        <p role="alert" className="text-center text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
