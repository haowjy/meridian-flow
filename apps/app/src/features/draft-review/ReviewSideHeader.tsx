import { t } from "@lingui/core/macro";
import { useReviewLayout } from "./review-mode";

export function ReviewSideHeader() {
  const layout = useReviewLayout();
  if (layout !== "side") return null;

  return (
    <div
      data-review-side-header
      className="meridian-review-side-header grid grid-cols-2 items-center border-b border-border-subtle bg-paper py-1.5 text-xs font-medium tracking-wider uppercase select-none"
    >
      <span className="truncate text-muted-foreground">{t`Live`}</span>
      <span className="truncate text-jade-text">{t`Draft`}</span>
    </div>
  );
}
