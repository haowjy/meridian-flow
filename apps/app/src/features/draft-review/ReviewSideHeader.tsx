import type { OpenDocument } from "@/client/stores";
import { DocumentVersionMenu } from "@/features/editor/DocumentVersionMenu";
import { ReviewTargetPicker } from "./ReviewTargetPicker";
import { type ReviewMode, useReviewLayout } from "./review-mode";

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
  if (layout !== "side") return null;

  return (
    <div
      data-review-side-header
      className="grid grid-cols-2 items-center gap-x-[2.75rem] border-b border-border-subtle bg-paper py-1.5 pl-[calc(max(0px,(100%-76rem)/2)+3rem)] pr-[calc(max(0px,(100%-76rem)/2)+3rem)]"
    >
      <div className="flex min-w-0 items-center">
        <ReviewTargetPicker mode={mode} />
      </div>
      <div className="flex min-w-0 items-center">
        <DocumentVersionMenu projectId={projectId} document={document} />
      </div>
    </div>
  );
}
