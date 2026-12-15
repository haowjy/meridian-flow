import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useProseCheckDetector } from "./runtime-hooks";

function formatMb(bytes: number): number {
  return Math.max(0, Math.round(bytes / (1024 * 1024)));
}

/**
 * Settings -> Preferences -> This device row for the browser-local AI detector.
 * Renders nothing until the < 20 ms live eligibility check resolves.
 */
export function LocalDetectorSettingsRow() {
  const detector = useProseCheckDetector();
  if (!detector) return null;

  const { state } = detector;

  const removeButton = (
    <Button
      variant="outline"
      size="sm"
      className="text-destructive hover:bg-destructive-tint hover:text-destructive"
      onClick={() => void detector.remove()}
    >
      <Trans>Remove</Trans>
    </Button>
  );

  let subtitle: React.ReactNode;
  let controls: React.ReactNode = null;
  let progressPct: number | null = null;

  switch (state.kind) {
    case "unsupported": {
      subtitle = <Trans>Not supported on this browser or device</Trans>;
      controls = state.cached ? removeButton : null;
      break;
    }
    case "not_downloaded": {
      if (state.lastError === "storage") {
        subtitle = <Trans>Not enough browser storage (needs ~1.2 GB free)</Trans>;
        controls = (
          <Button size="sm" onClick={() => detector.retry()}>
            <Trans>Retry</Trans>
          </Button>
        );
      } else if (state.lastError) {
        subtitle = <Trans>Couldn’t download (no partial files kept)</Trans>;
        controls = (
          <Button size="sm" onClick={() => detector.retry()}>
            <Trans>Retry</Trans>
          </Button>
        );
      } else {
        subtitle =
          state.backend === "gpu" ? (
            <Trans>Not downloaded (553 MB, runs on GPU)</Trans>
          ) : (
            <Trans>Not downloaded (553 MB, runs on CPU)</Trans>
          );
        controls = (
          <Button size="sm" onClick={() => detector.download()}>
            <Trans>Download</Trans>
          </Button>
        );
      }
      break;
    }
    case "downloading": {
      const receivedMb = formatMb(state.receivedBytes);
      const totalMb = Math.max(1, formatMb(state.totalBytes));
      progressPct = Math.min(
        100,
        Math.max(0, Math.round((state.receivedBytes / Math.max(1, state.totalBytes)) * 100)),
      );
      subtitle = (
        <span className="tabular-nums">
          <Trans>
            Downloading {receivedMb} of {totalMb} MB
          </Trans>
        </span>
      );
      controls = (
        <Button variant="quiet" size="sm" onClick={() => detector.cancelDownload()}>
          <Trans>Cancel</Trans>
        </Button>
      );
      break;
    }
    case "installed": {
      if (state.runtime === "unavailable") {
        subtitle = <Trans>Stopped after an error</Trans>;
        controls = (
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => detector.retry()}>
              <Trans>Retry</Trans>
            </Button>
            {removeButton}
          </div>
        );
      } else {
        subtitle = !state.enabled ? (
          <Trans>Turned off (553 MB cached, 0 MB active)</Trans>
        ) : state.backend === "gpu" ? (
          <Trans>Ready on GPU (553 MB)</Trans>
        ) : (
          <Trans>Ready on CPU (553 MB)</Trans>
        );
        controls = (
          <div className="flex items-center gap-2.5">
            <Switch
              checked={state.enabled}
              onCheckedChange={(on) => detector.setEnabled(on)}
              aria-label={t`Local AI detector`}
            />
            {removeButton}
          </div>
        );
      }
      break;
    }
  }

  return (
    <div className="space-y-2 border-t border-border-subtle pt-4" data-local-detector-settings-row>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            <Trans>Local AI detector</Trans>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
        </div>
        {controls ? <div className="shrink-0">{controls}</div> : null}
      </div>
      {progressPct !== null ? (
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-ink-fill-strong">
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
