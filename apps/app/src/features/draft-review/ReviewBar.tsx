import { t } from "@lingui/core/macro";
import { isReservedCommentPath } from "@meridian/contracts/address";
import { Columns2 } from "lucide-react";
import { useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { IconButton } from "@/components/ui/icon-button";
import { usePanePlace } from "@/features/project/pane-place";
import { useItemLauncher } from "@/features/project/review-launch";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { holdFocus, lastInputWasKeyboard, moveFocus } from "@/lib/focus-follow";
import { noticeAction } from "./CommandNotice";
import { useOptionalDraftReview } from "./DraftReviewProvider";
import { ReviewActions } from "./ReviewActions";
import { ReviewStepper } from "./ReviewStepper";
import { ReviewTargetPicker } from "./ReviewTargetPicker";
import {
  landOnLast,
  setReviewLayout,
  useChosenReviewLayout,
  useReviewFitsSide,
  useReviewMode,
  useReviewRows,
} from "./review-mode";

export function ReviewBar({ showNarrowTarget = false }: { showNarrowTarget?: boolean }) {
  const mode = useReviewMode();
  const review = useOptionalDraftReview();
  const layout = useChosenReviewLayout();
  const wide = useReviewFitsSide();
  const rows = useReviewRows() ?? [];
  const draftList = useOwnerDrafts(mode?.projectId ?? null, mode?.draftId ?? null);
  const files = draftList.files ?? [];
  const { openReview } = useItemLauncher();
  const touch = useCoarsePointer();
  const pane = usePanePlace();
  if (!mode || !review) return null;
  const focused = rows.findIndex((row) => row.id === mode.changeId);
  const locked = review.controller.dispositionLocked;
  const currentFile = files.find((file) => file.documentId === mode.documentId);
  const canApplyDocument = currentFile?.canApply ?? false;
  const canDiscardDocument = currentFile?.canDiscard ?? false;
  const ref = {
    documentId: mode.documentId,
    itemKey: mode.itemKey,
    ...(currentFile ? { listId: currentFile.item.listId } : {}),
  };
  const deleted = currentFile?.item.tree?.deleted;
  const live = mode.target === "live";
  const changed = live
    ? files.filter(
        (file) =>
          file.item.pending && file.openLocation && !isReservedCommentPath(file.openLocation.path),
      )
    : [];
  const here = changed.findIndex((file) => file.documentId === mode.documentId);
  const counted = (files: typeof changed) =>
    files.reduce(
      (sum, file) => (file.documentId === mode.documentId ? sum : sum + file.item.changeCount),
      0,
    );
  const before = here < 0 ? 0 : counted(changed.slice(0, here));
  const total = rows.length + counted(changed);
  const elsewhere = changed.some((file) => file.documentId !== mode.documentId);

  const step = (direction: 1 | -1) => {
    const next = focused + direction;
    if (next >= 0 && next < rows.length) return mode.focus(rows[next].id);
    const from = here >= 0 ? here : direction === 1 ? -1 : changed.length;
    const file = changed.at((from + direction + changed.length) % changed.length);
    if (!file?.openLocation || file.documentId === mode.documentId) {
      if (rows.length > 0) mode.focus(rows[direction === 1 ? 0 : rows.length - 1].id);
      return;
    }
    if (direction === -1) landOnLast(pane, file.documentId);
    openReview({
      draftId: mode.draftId,
      documentId: file.documentId,
      itemKey: file.item.itemKey,
      contextLocation: file.openLocation,
      documentName: file.documentName ?? undefined,
      draftOnly: file.draftOnly,
      replace: true,
    });
  };
  const pressChapter = (verdict: "apply" | "discard", event: { currentTarget: HTMLElement }) => {
    const page = event.currentTarget.closest<HTMLElement>("[data-paint-frame]");
    if (page)
      holdFocus(
        () => pageNoticeAction(page),
        undefined,
        (element) => moveFocus(element, { ring: lastInputWasKeyboard() }),
      );
    mode.close();
    void review.controller.pressDocument(verdict, ref);
  };

  return (
    <div
      data-review-bar={mode.documentId}
      className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-xl border border-border bg-card px-1.5 py-1 shadow-float"
    >
      {showNarrowTarget ? (
        <span className="flex min-w-0 items-center gap-1 @[480px]:hidden">
          <ReviewTargetPicker mode={mode} />
          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden />
        </span>
      ) : null}
      <ReviewStepper
        count={total}
        crosses={elsewhere}
        focusedIndex={focused < 0 ? -1 : before + focused}
        disabled={total === 0}
        onStep={step}
        touch={touch}
      />
      {wide ? (
        <>
          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle" aria-hidden />
          <IconButton
            size="xs"
            variant="quiet"
            label={layout === "side" ? t`Show inline` : t`Show side by side`}
            aria-pressed={layout === "side"}
            onClick={() => setReviewLayout(layout === "side" ? "inline" : "side")}
            className="size-6 rounded-md"
          >
            <Columns2 aria-hidden />
          </IconButton>
        </>
      ) : null}
      {live && (canDiscardDocument || canApplyDocument) ? (
        <>
          <span
            className={
              showNarrowTarget
                ? "mx-0.5 hidden h-3.5 w-px shrink-0 bg-border-subtle @[480px]:block"
                : "mx-0.5 h-3.5 w-px shrink-0 bg-border-subtle"
            }
            aria-hidden
          />
          <ReviewActions
            scope="document"
            named
            labels={{
              discard: deleted ? t`Restore file` : t`Discard file`,
              apply: t`Apply file`,
            }}
            words={deleted ? { discard: t`Restore file` } : undefined}
            density="full"
            showApplyIcon
            touch={touch}
            disabled={locked}
            onDiscard={canDiscardDocument ? (event) => pressChapter("discard", event) : undefined}
            onApply={canApplyDocument ? (event) => pressChapter("apply", event) : undefined}
          />
        </>
      ) : null}
    </div>
  );
}

const pageNoticeAction = (page: HTMLElement) => {
  const foot = page.querySelector<HTMLElement>("[data-page-notice]");
  return foot ? noticeAction(foot) : null;
};
