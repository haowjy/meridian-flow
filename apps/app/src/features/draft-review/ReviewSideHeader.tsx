import { t } from "@lingui/core/macro";
import { useReviewLayout } from "./review-mode";

export function ReviewSideHeader() {
  const layout = useReviewLayout();
  if (layout !== "side") return null;

  return (
    <div
      data-review-side-header
      className="grid grid-cols-2 items-center gap-x-[2.75rem] border-b border-border-subtle bg-paper py-1.5 pl-[calc(max(0px,(100%-76rem)/2)+3rem)] pr-[calc(max(0px,(100%-76rem)/2)+3rem)] text-xs font-medium tracking-wider uppercase select-none"
    >
      <span className="truncate text-muted-foreground">{t`Live`}</span>
      <span className="truncate text-jade-text">{t`Draft`}</span>
    </div>
  );
}
