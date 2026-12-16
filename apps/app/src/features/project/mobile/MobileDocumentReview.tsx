import type { ReactNode } from "react";
import type { OpenDocument } from "@/client/stores";
import { PageNotice } from "@/features/draft-review/PageNotice";
import { ReviewBar } from "@/features/draft-review/ReviewBar";
import { ReviewChangesButton } from "@/features/draft-review/ReviewChangesButton";
import { useReviewMode } from "@/features/draft-review/review-mode";
import { DocumentVersionMenu } from "@/features/editor/DocumentVersionMenu";
import { MobileKeyboardAware } from "./MobileKeyboardAware";

export function MobileDocumentReview({
  projectId,
  document,
  children,
}: {
  projectId: string;
  document: OpenDocument;
  children: ReactNode;
}) {
  const mode = useReviewMode();

  return (
    <MobileKeyboardAware>
      <div data-command-surface className="relative flex min-h-0 flex-1 flex-col">
        {mode ? (
          <div
            className="flex min-h-12 shrink-0 items-center gap-2 border-b border-border-subtle bg-paper"
            style={{
              paddingLeft: "calc(0.5rem + env(safe-area-inset-left))",
              paddingRight: "calc(0.5rem + env(safe-area-inset-right))",
            }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <DocumentVersionMenu projectId={projectId} document={document} touch />
            </div>
            <ReviewChangesButton document={document} />
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
        <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex flex-col items-center gap-2">
          <PageNotice projectId={projectId} documentId={document.documentId} inline />
          {mode ? <ReviewBar /> : null}
        </div>
      </div>
    </MobileKeyboardAware>
  );
}
