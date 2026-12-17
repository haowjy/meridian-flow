import { t } from "@lingui/core/macro";
import { FilePen, type LucideIcon, Radio } from "lucide-react";
import { useReviewLayout } from "./review-mode";

type Column = { icon: LucideIcon; label: string };

export function ReviewSideHeader({ base, current }: { base?: Column; current?: Column }) {
  const layout = useReviewLayout();
  if (layout !== "side") return null;
  const left = base ?? { icon: Radio, label: t`Live` };
  const right = current ?? { icon: FilePen, label: t`Draft` };

  return (
    <div
      data-review-side-header
      className="meridian-review-side-header border-b border-border-subtle bg-paper py-1.5 text-xs font-medium tracking-wider uppercase select-none"
    >
      <span className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground">
        <left.icon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{left.label}</span>
      </span>
      <span className="inline-flex min-w-0 items-center gap-1.5 text-jade-text">
        <right.icon className="size-3.5 shrink-0" aria-hidden />
        <span className="truncate">{right.label}</span>
      </span>
    </div>
  );
}
