import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import type { DocumentCheck, LocalDetector } from "@/core/prose-check";
import { cn } from "@/lib/utils";

type AiCheckPillProps = {
  detector: LocalDetector;
  documentCheck: DocumentCheck;
  flaggedCount: number;
  highCount: number;
  expanded: boolean;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onTogglePin: () => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
};

type PillPresentation = {
  dotClass: string;
  label: ReactNode;
};

function getPillPresentation(
  detector: LocalDetector,
  documentCheck: DocumentCheck,
  flaggedCount: number,
  highCount: number,
): PillPresentation {
  const { state } = detector;

  if (state.kind === "downloading") {
    const pct = Math.min(
      100,
      Math.max(0, Math.round((state.receivedBytes / Math.max(1, state.totalBytes)) * 100)),
    );
    return {
      dotClass: "bg-primary prose-check-pill-pulse",
      label: <Trans>Downloading {pct}%</Trans>,
    };
  }

  if (state.kind === "not_downloaded" || (state.kind === "installed" && !state.enabled)) {
    return {
      dotClass: "bg-muted-foreground/55",
      label: <Trans>AI check</Trans>,
    };
  }

  if (state.kind === "installed" && state.runtime === "unavailable") {
    return {
      dotClass: "bg-muted-foreground/55",
      label: <Trans>Detector stopped</Trans>,
    };
  }

  // Not checking this view yet (the first cache lookup is in flight): nothing to report.
  if (documentCheck.status.kind === "off") {
    return {
      dotClass: "bg-muted-foreground/55",
      label: <Trans>AI check</Trans>,
    };
  }

  if (documentCheck.status.kind === "scanning") {
    const { done, total } = documentCheck.status;
    return {
      dotClass: "bg-primary prose-check-pill-pulse",
      label: (
        <Trans>
          Scoring {done} of {total}
        </Trans>
      ),
    };
  }

  if (documentCheck.status.kind === "paused") {
    const { done, total } = documentCheck.status;
    return {
      dotClass: "bg-muted-foreground/55",
      label: (
        <Trans>
          Paused ({done} of {total})
        </Trans>
      ),
    };
  }

  if (state.kind === "installed" && state.runtime === "loading") {
    return {
      dotClass: "bg-primary prose-check-pill-pulse",
      label: <Trans>AI check</Trans>,
    };
  }

  if (flaggedCount > 0) {
    return {
      dotClass: highCount > 0 ? "bg-cinnabar" : "bg-warning",
      label: <Trans>{flaggedCount} flagged</Trans>,
    };
  }

  return {
    dotClass: "bg-primary",
    label: <Trans>No flags</Trans>,
  };
}

export function AiCheckPill({
  detector,
  documentCheck,
  flaggedCount,
  highCount,
  expanded,
  triggerRef,
  onTogglePin,
  onPointerEnter,
  onPointerLeave,
}: AiCheckPillProps) {
  if (detector.state.kind === "unsupported") return null;

  const { dotClass, label } = getPillPresentation(detector, documentCheck, flaggedCount, highCount);

  return (
    <span className="inline-flex items-center gap-2.5 not-first:before:h-3 not-first:before:w-px not-first:before:bg-border not-first:before:content-['']">
      <button
        ref={triggerRef}
        type="button"
        onClick={onTogglePin}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        aria-expanded={expanded}
        aria-haspopup="dialog"
        aria-label={t`AI check`}
        data-prose-check-pill
        className={cn(
          "focus-ring -mx-1 -my-0.5 inline-flex items-center gap-1.5 rounded-full px-1.5 py-0.5 text-xs font-medium tabular-nums text-foreground transition-colors hover:bg-ink-fill",
          expanded && "bg-ink-fill",
        )}
      >
        <span className={cn("size-[7px] shrink-0 rounded-full", dotClass)} aria-hidden />
        <span>{label}</span>
      </button>
    </span>
  );
}
