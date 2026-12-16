import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OpenDocument } from "@/client/stores";
import { Chip } from "@/components/ui/chip";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useDraftPage, useReviewMode, useReviewRows, useReviewSurface } from "./review-mode";

export function ReviewChangesButton({ document }: { document: OpenDocument }) {
  const page = useDraftPage();
  const mode = useReviewMode();
  const rows = useReviewRows();
  const surface = useReviewSurface();
  const count = rows?.length ?? 0;

  if (!mode && (!page || count === 0 || document.kind !== "tracked")) return null;

  const active = Boolean(mode);
  const fullLabel = active
    ? t`Hide changes (view clean)`
    : plural(count, { one: "Show # change", other: "Show # changes" });

  const handleClick = () => {
    if (mode) {
      mode.close();
      return;
    }
    surface?.setClean(false);
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Chip asChild interactive className={cn(active && "bg-ink-fill-strong")}>
          <button type="button" aria-label={fullLabel} aria-pressed={active} onClick={handleClick}>
            <span className="inline-flex select-none items-center gap-1 whitespace-nowrap">
              <Trans>Changes</Trans>
              {count > 0 ? <span className="tabular-nums text-jade-text">{count}</span> : null}
            </span>
          </button>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">{fullLabel}</TooltipContent>
    </Tooltip>
  );
}
