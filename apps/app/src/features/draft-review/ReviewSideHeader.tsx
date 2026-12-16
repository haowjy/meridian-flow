import { t } from "@lingui/core/macro";
import { ArrowLeftRight } from "lucide-react";
import type { OpenDocument } from "@/client/stores";
import { IconButton } from "@/components/ui/icon-button";
import { DocumentVersionMenu } from "@/features/editor/DocumentVersionMenu";
import { ReviewTargetPicker } from "./ReviewTargetPicker";
import {
  type ReviewMode,
  setReviewSideSwapped,
  useReviewLayout,
  useReviewSideSwapped,
} from "./review-mode";

export function ReviewSideHeader({
  mode,
  projectId,
  document,
}: {
  mode: ReviewMode;
  projectId: string;
  document: OpenDocument;
}) {
  const layout = useReviewLayout();
  const swapped = useReviewSideSwapped();
  if (layout !== "side") return null;

  const reference = <ReviewTargetPicker mode={mode} />;
  const draft = (
    <DocumentVersionMenu
      projectId={projectId}
      document={document}
      onSelectLive={() => {
        if (mode.target !== "live") mode.retarget("live");
        setReviewSideSwapped(!swapped);
      }}
    />
  );

  return (
    <div
      data-review-side-header
      className="relative grid grid-cols-2 items-center gap-x-[2.75rem] border-b border-border-subtle bg-paper py-1.5 pl-[calc(max(0px,(100%-76rem)/2)+3rem)] pr-[calc(max(0px,(100%-76rem)/2)+3rem)]"
    >
      <div className="flex min-w-0 items-center">{swapped ? draft : reference}</div>
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
        <IconButton
          variant="quiet"
          size="xs"
          className="pointer-events-auto"
          label={t`Swap columns`}
          onClick={() => setReviewSideSwapped(!swapped)}
        >
          <ArrowLeftRight className="size-3.5" aria-hidden />
        </IconButton>
      </div>
      <div className="flex min-w-0 items-center">{swapped ? reference : draft}</div>
    </div>
  );
}
