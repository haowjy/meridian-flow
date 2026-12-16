import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import {
  downloadProgress,
  MELD_DOWNLOAD_MB,
  MELD_MIN_FREE_GB,
  toMegabytes,
  useLocalDetector,
} from "@/core/prose-check";
import { ExperimentalTag } from "./ExperimentalTag";

const downloadMb = MELD_DOWNLOAD_MB;
const minFreeGb = MELD_MIN_FREE_GB;

/**
 * Settings -> Preferences -> This browser only row for the browser-local AI detector.
 * Renders nothing until the < 20 ms live eligibility check resolves.
 */
export function LocalDetectorSettingsRow() {
  const detector = useLocalDetector();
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
      if (state.reason === "language") return null;
      subtitle = <Trans>Not available in this browser</Trans>;
      controls = state.cached ? removeButton : null;
      break;
    }
    case "not_downloaded": {
      if (state.lastError === "storage") {
        subtitle = <Trans>Needs about {minFreeGb} GB of free space</Trans>;
        controls = (
          <Button size="sm" onClick={() => detector.retry()}>
            <Trans>Retry</Trans>
          </Button>
        );
      } else if (state.lastError) {
        subtitle = <Trans>Couldn’t download</Trans>;
        controls = (
          <Button size="sm" onClick={() => detector.retry()}>
            <Trans>Retry</Trans>
          </Button>
        );
      } else {
        subtitle = <Trans>{downloadMb} MB download</Trans>;
        controls = (
          <Button size="sm" onClick={() => detector.download()}>
            <Trans>Download</Trans>
          </Button>
        );
      }
      break;
    }
    case "downloading": {
      const receivedMb = toMegabytes(state.receivedBytes);
      const totalMb = Math.max(1, toMegabytes(state.totalBytes));
      progressPct = downloadProgress(state.receivedBytes, state.totalBytes);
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
        subtitle = <Trans>Downloaded ({downloadMb} MB)</Trans>;
        controls = (
          <div className="flex items-center gap-2.5">
            <Switch
              checked={state.enabled}
              onCheckedChange={(on) => detector.setEnabled(on)}
              aria-label={t`AI check`}
            />
            {removeButton}
          </div>
        );
      }
      break;
    }
  }

  return (
    <div className="space-y-2" data-local-detector-settings-row>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <Trans>AI check</Trans>
            <ExperimentalTag />
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">{subtitle}</p>
        </div>
        {controls ? <div className="shrink-0">{controls}</div> : null}
      </div>
      {progressPct !== null ? (
        <Progress value={progressPct} label={t`Downloading AI check`} className="w-full" />
      ) : null}
    </div>
  );
}
