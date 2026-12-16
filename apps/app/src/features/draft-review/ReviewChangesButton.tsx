import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OpenDocument } from "@/client/stores";
import { Chip } from "@/components/ui/chip";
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
        <Chip
          asChild
          interactive
          className={cn(
            "inline-grid min-w-[4.75rem] place-items-center",
            active && "bg-ink-fill-strong",
          )}
        >
          <button type="button" aria-label={fullLabel} onClick={handleClick}>
            <span
              aria-hidden
              className={cn(
                "col-start-1 row-start-1 inline-flex select-none items-center gap-1 whitespace-nowrap",
                active && "invisible",
              )}
            >
              <Trans>Review</Trans>
              <span className="tabular-nums text-jade-text">{count}</span>
            </span>
            <span
              aria-hidden
              className={cn(
                "col-start-1 row-start-1 select-none whitespace-nowrap",
                !active && "invisible",
              )}
            >
              <Trans>Done</Trans>
            </span>
          </button>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">{fullLabel}</TooltipContent>
    </Tooltip>
  );
}
