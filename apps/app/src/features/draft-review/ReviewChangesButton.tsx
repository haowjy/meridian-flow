import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OpenDocument } from "@/client/stores";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useItemLauncher } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";
import { useDraftPage, useReviewMode, useReviewRows } from "./review-mode";

export function ReviewChangesButton({ document }: { document: OpenDocument }) {
  const page = useDraftPage();
  const mode = useReviewMode();
  const rows = useReviewRows();
  const { openReview } = useItemLauncher();
  const count = rows?.length ?? 0;

  if (!mode && (!page || count === 0 || document.kind !== "tracked")) return null;

  const active = Boolean(mode);
  const fullLabel = active
    ? t`Done reviewing`
    : plural(count, { one: "Review # change", other: "Review # changes" });

  const handleClick = () => {
    if (mode) {
      mode.close();
      return;
    }
    if (!page || document.kind !== "tracked") return;
    openReview({
      draftId: page.draftId,
      documentId: page.documentId,
      itemKey: page.itemKey,
      contextLocation: {
        scheme: document.scheme,
        path: document.path,
        ...(document.mountAlias ? { mountAlias: document.mountAlias } : {}),
      },
      documentName: document.name,
    });
  };

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={fullLabel}
          aria-pressed={active || undefined}
          onClick={handleClick}
          className={cn(
            "focus-ring inline-grid h-6 min-w-[4.75rem] shrink-0 place-items-center rounded-md border border-transparent px-2 text-xs font-medium text-foreground transition-colors coarse:min-h-11",
            active ? "bg-ink-fill-strong" : "bg-ink-fill hover:bg-ink-fill-strong",
          )}
        >
          <span
            aria-hidden={active || undefined}
            className={cn(
              "col-start-1 row-start-1 inline-flex items-center gap-1 whitespace-nowrap",
              active && "invisible",
            )}
          >
            <Trans>Review</Trans>
            <span className="tabular-nums text-jade-text">{count}</span>
          </span>
          <span
            aria-hidden={!active || undefined}
            className={cn("col-start-1 row-start-1 whitespace-nowrap", !active && "invisible")}
          >
            <Trans>Done</Trans>
          </span>
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{fullLabel}</TooltipContent>
    </Tooltip>
  );
}
