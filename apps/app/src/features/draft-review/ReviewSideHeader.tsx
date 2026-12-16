import { t } from "@lingui/core/macro";
import { FilePen, Radio } from "lucide-react";
import { useReviewLayout } from "./review-mode";

export function ReviewSideHeader() {
  const layout = useReviewLayout();
  if (layout !== "side") return null;

  return (
    <div
      data-review-side-header
      className="meridian-review-side-header border-b border-border-subtle bg-paper py-1.5 text-xs font-medium tracking-wider uppercase select-none"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <Radio className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t`Live`}</span>
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-jade-text">
        <FilePen className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t`Draft`}</span>
      </span>
    </div>
  );
}
