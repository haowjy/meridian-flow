import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { useDraftCommandOwner } from "@/client/account/account-context";
import { useWorks } from "@/client/query/useWorks";
import type { OpenDocument } from "@/client/stores";
import {
  DraftReviewBoundary,
  type DraftReviewContextValue,
  useDraftReviewScopeValue,
} from "@/features/draft-review/DraftReviewProvider";
import {
  type CompareMode,
  CompareModeProvider,
  type DraftPage,
  DraftPageProvider,
  type ReviewMode,
  ReviewModeProvider,
  ReviewSurface,
  ReviewSurfaceProvider,
} from "@/features/draft-review/review-mode";
import { useHostCompareMode } from "./use-compare-mode";
import { useHostReviewMode } from "./use-review-mode";
import { useWorkScopeState } from "./use-work-scope";
import { type DocumentPaint, useDocumentPaint } from "./views";

export type DocumentReview = {
  value: DraftReviewContextValue;
  paint: DocumentPaint;
  mode: ReviewMode | null;
  compare: CompareMode | null;
  page: DraftPage | null;
  surface: ReviewSurface;
};

const DocumentPaintContext = createContext<DocumentPaint | null>(null);

export function useHostDocumentPaint(): DocumentPaint | null {
  return useContext(DocumentPaintContext);
}

export function useDocumentReview(
  projectId: string,
  hostTab: OpenDocument | null,
  showing: boolean,
): DocumentReview {
  const paint = useDocumentPaint(projectId, hostTab);
  const documentId = showing ? (hostTab?.documentId ?? null) : null;
  const { workId: activeWorkId } = useWorkScopeState(projectId);
  const { works, noWork } = useWorks(projectId);
  const draftId = paint.draft?.draftId ?? paint.scopeDraftId ?? "";
  const reviewWork =
    (draftId ? works?.find((work) => work.draftId === draftId) : undefined) ??
    (activeWorkId === noWork?.id
      ? noWork
      : (works?.find((work) => work.id === activeWorkId) ?? null));
  const value = useDraftReviewScopeValue({ projectId, work: reviewWork, draftId });

  const [surface] = useState(() => new ReviewSurface());
  const mode = useHostReviewMode(projectId, documentId, paint, surface);
  const compare = useHostCompareMode(projectId, hostTab, showing);
  const pin = paint.draft;
  const page = useMemo(
    () =>
      documentId && pin
        ? { projectId, documentId, draftId: pin.draftId, itemKey: pin.itemKey }
        : null,
    [projectId, documentId, pin],
  );
  const { notices } = useDraftCommandOwner();
  const pageDraftId = page?.draftId;
  useEffect(
    () => (documentId && pageDraftId ? notices.showPage(documentId, pageDraftId) : undefined),
    [notices, documentId, pageDraftId],
  );
  return { value, paint, mode, compare, page, surface };
}

export function DocumentReviewProvider({
  projectId,
  document,
  showing,
  children,
}: {
  projectId: string;
  document: OpenDocument | null;
  showing: boolean;
  children: ReactNode;
}) {
  const review = useDocumentReview(projectId, document, showing);
  return (
    <DraftReviewBoundary value={review.value}>
      <DocumentPaintContext.Provider value={review.paint}>
        <DraftPageProvider value={review.page}>
          <ReviewModeProvider value={review.mode}>
            <CompareModeProvider value={review.compare}>
              <ReviewSurfaceProvider value={review.surface}>{children}</ReviewSurfaceProvider>
            </CompareModeProvider>
          </ReviewModeProvider>
        </DraftPageProvider>
      </DocumentPaintContext.Provider>
    </DraftReviewBoundary>
  );
}
