import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ThreadSwapPreview } from "@meridian/contracts/threads";
import { AlertTriangle } from "lucide-react";

type WarmSetup = NonNullable<ThreadSwapPreview["previousWarmSetup"]>;

export function isSwapBannerVisible(preview: ThreadSwapPreview | null): boolean {
  if (!preview) return false;
  if (preview.contextDegradation !== "none") return true;
  return preview.cacheState === "cold" && preview.estimatedExtraInputCredits !== null;
}

function bannerMessage(preview: ThreadSwapPreview, harnessName: string): string | null {
  if (!isSwapBannerVisible(preview)) return null;
  const credits = preview.estimatedExtraInputCredits;
  if (preview.contextDegradation === "history_converted") {
    return credits !== null
      ? t`About ${credits} extra credits: ${harnessName} reads a shortened copy.`
      : t`Switching here: ${harnessName} reads a shortened copy.`;
  }
  if (preview.contextDegradation === "reasoning_dropped") {
    return credits !== null
      ? t`About ${credits} extra credits: rereads chat without earlier thinking.`
      : t`Switching here: AI rereads chat without earlier thinking.`;
  }
  return credits !== null ? t`About ${credits} extra credits: AI has to reread this chat.` : null;
}

function revertLabel(
  prev: WarmSetup,
  currentAgentSlug: string | null,
  currentModelId: string | null,
): string {
  if (currentAgentSlug && prev.agentSlug === currentAgentSlug) {
    return t`Use previous model`;
  }
  if (currentModelId && prev.modelId === currentModelId) {
    return t`Use previous ${prev.agentName}`;
  }
  return t`Use previous ${prev.agentName} / ${prev.modelName}`;
}

export function AdaptiveSwapBanner({
  preview,
  currentAgentSlug,
  currentModelId,
  harnessName = "Claude Code",
  onRevert,
  onStartNewChat,
}: {
  preview: ThreadSwapPreview | null;
  currentAgentSlug: string | null;
  currentModelId: string | null;
  harnessName?: string;
  onRevert?: (setup: WarmSetup) => void;
  onStartNewChat?: () => void;
}) {
  if (!preview) return null;
  const message = bannerMessage(preview, harnessName);
  if (!message) return null;

  const prev = preview.previousWarmSetup;

  return (
    <div
      role="status"
      data-swap-banner=""
      className="mb-2 flex flex-nowrap items-center justify-between gap-2.5 rounded-lg border border-warning/35 bg-warning-tint px-2.5 py-1.5 text-xs leading-snug text-foreground [[data-picker-open]_&]:pointer-events-none [[data-picker-open]_&]:invisible"
    >
      <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        <AlertTriangle aria-hidden className="size-3.5 shrink-0 text-warning-ink" />
        <span className="truncate">{message}</span>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {prev && onRevert ? (
          <button
            type="button"
            className="inline-flex h-6 items-center justify-center rounded-md border border-warning/35 bg-card px-2 text-[11.5px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-warning/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            onClick={() => onRevert(prev)}
          >
            {revertLabel(prev, currentAgentSlug, currentModelId)}
          </button>
        ) : null}
        {onStartNewChat ? (
          <button
            type="button"
            className={
              prev && onRevert
                ? "inline-flex h-6 items-center justify-center rounded-md px-2 text-[11.5px] font-medium whitespace-nowrap text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
                : "inline-flex h-6 items-center justify-center rounded-md border border-warning/35 bg-card px-2 text-[11.5px] font-medium whitespace-nowrap text-foreground transition-colors hover:bg-warning/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus"
            }
            onClick={onStartNewChat}
          >
            <Trans>Start new chat</Trans>
          </button>
        ) : null}
      </div>
    </div>
  );
}
