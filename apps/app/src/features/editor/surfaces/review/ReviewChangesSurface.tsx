import type { Editor } from "@tiptap/core";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import {
  caretReviewRow,
  LIVE_BASE,
  type ReviewBase,
  type ReviewChangesConfig,
  type ReviewVerdict,
  reviewChangesKey,
  setReviewChanges,
} from "@/core/editor/extensions/review-changes/ReviewChangesExtension";
import type { ReviewRow } from "@/core/editor/extensions/review-changes/review-rows";
import { parseBase } from "@/core/editor/extensions/review-changes/text-base";
import { useOptionalDraftReview } from "@/features/draft-review/DraftReviewProvider";
import {
  landed,
  landingOf,
  useCompareMode,
  useDraftPage,
  useReviewLayout,
  useReviewMode,
  useReviewSurface,
} from "@/features/draft-review/review-mode";
import { usePanePlace } from "@/features/project/pane-place";

const SIDE_BY_SIDE_MIN_PX = 680;

export function ReviewChangesSurface({ editor }: { editor: Editor }) {
  const mode = useReviewMode();
  const review = useOptionalDraftReview();
  const ownerRevision = useSyncExternalStore(
    review?.controller.owner.subscribe ?? noSubscription,
    review?.controller.owner.snapshot ?? zeroSnapshot,
    zeroSnapshot,
  );
  const layout = useReviewLayout();
  const surface = useReviewSurface();
  const pane = usePanePlace();
  const page = useDraftPage();
  const documentId = page?.documentId ?? null;
  const draftId = page?.draftId ?? null;
  const draftList = useOwnerDrafts(mode?.projectId ?? null, mode?.draftId ?? null);
  const currentFile = documentId ? draftList.fileForDocument(documentId) : null;
  const canApply = currentFile?.canApply === true && !currentFile.item.wholeItem;
  const canDiscard = currentFile?.canDiscard === true && !currentFile.item.wholeItem;
  const currentListId = currentFile?.item.listId;
  const changeId = mode?.changeId ?? null;
  const hidden = useMemo(
    () => review?.controller.owner.heldChanges(mode?.itemKey ?? "") ?? new Set<string>(),
    [review, mode?.itemKey, ownerRevision],
  );
  const latest = useRef({ mode, review, hidden });
  latest.current = { mode, review, hidden };
  const compare = useCompareMode();
  const latestCompare = useRef(compare);
  latestCompare.current = compare;
  const compareText = compare?.reference.status === "ready" ? compare.reference.text : null;
  const compareBase = useMemo<ReviewBase | null>(
    () =>
      compareText === null ? null : { kind: "text", blocks: parseBase(editor.schema, compareText) },
    [compareText, editor],
  );
  const compareChange = compare?.changeId ?? null;
  const active = page !== null || compareBase !== null;
  const reviewing = mode !== null;

  const currentRows = () => {
    if (editor.isDestroyed) return null;
    const state = reviewChangesKey.getState(editor.state);
    return state?.config ? state.rows : null;
  };

  const closeIfEmpty = () => {
    const { mode, hidden } = latest.current;
    const left = currentRows()?.filter((row) => !hidden.has(row.id));
    if (mode && left?.length === 0 && mode.listed === false) mode.close();
  };
  useEffect(closeIfEmpty, [mode?.listed]);

  useEffect(() => {
    if (!active || !documentId || !draftId || compareBase || editor.isDestroyed) return;
    const visible = (all: readonly ReviewRow[]) => all.filter((row) => !hidden.has(row.id));
    const nextAfter = (row: ReviewRow) => {
      const before = visible(currentRows() ?? []);
      const index = before.findIndex((each) => each.id === row.id);
      return before[index + 1] ?? before[index - 1];
    };
    const press = (verdict: ReviewVerdict, row: ReviewRow) => {
      const { mode, review } = latest.current;
      if (!mode || !review || review.controller.dispositionLocked) return;
      if (verdict === "apply" && !canApply) return;
      if (verdict === "discard" && !canDiscard) return;
      const ref = {
        documentId: mode.documentId,
        itemKey: mode.itemKey,
        ...(currentListId ? { listId: currentListId } : {}),
      };
      const next = nextAfter(row);
      if (next) mode.focus(next.id);
      else mode.close();
      void review.controller.pressChange(verdict, ref, row.id);
    };
    let published = false;
    const settle = (all: readonly ReviewRow[], caretRow?: string) => {
      const { mode } = latest.current;
      const left = visible(all);
      if (mode && left.length === 0 && mode.listed === false) mode.close();
      if (!mode || left.length === 0) return;
      if (caretRow && caretRow !== mode.changeId) return mode.focus(caretRow);
      if (left.some((row) => row.id === mode.changeId)) return landed(pane, mode.documentId);
      const named = mode.changeId
        ? left.find((row) => row.members?.includes(mode.changeId ?? ""))
        : undefined;
      const landing =
        named ?? (landingOf(pane, mode.documentId) === "last" ? left.at(-1) : left[0]);
      if (landing) mode.focus(landing.id);
    };
    const config: ReviewChangesConfig = {
      base: LIVE_BASE,
      layout: reviewing ? layout : "count",
      focus: changeId,
      hidden,
      canApply,
      canDiscard,
      press,
      focusRow: (id) => latest.current.mode?.focus(id),
      onRows: (all, caretRow) => {
        published = true;
        surface?.publishRows(visible(all));
        settle(all, caretRow);
      },
    };
    setReviewChanges(editor.view, config);
    if (!published) {
      const all = currentRows();
      if (all) {
        surface?.publishRows(visible(all));
        settle(all);
      }
    }
  }, [
    active,
    reviewing,
    documentId,
    draftId,
    editor,
    layout,
    changeId,
    hidden,
    canApply,
    canDiscard,
    currentListId,
    surface,
    pane,
    compareBase,
  ]);

  useEffect(() => {
    if (!compareBase || editor.isDestroyed) return;
    const settle = (all: readonly ReviewRow[], caretRow?: string) => {
      const compare = latestCompare.current;
      if (!compare) return;
      if (all.length === 0) return compare.close();
      if (caretRow && caretRow !== compare.changeId) return compare.focus(caretRow);
      if (!all.some((row) => row.id === compare.changeId)) compare.focus(all[0].id);
    };
    let published = false;
    setReviewChanges(editor.view, {
      base: compareBase,
      layout,
      focus: compareChange,
      hidden: NO_ROWS,
      canApply: false,
      canDiscard: false,
      press: () => {},
      focusRow: (id) => latestCompare.current?.focus(id),
      onRows: (all, caretRow) => {
        published = true;
        surface?.publishRows(all);
        settle(all, caretRow);
      },
    });
    if (!published) {
      const all = currentRows();
      if (all) {
        surface?.publishRows(all);
        settle(all);
      }
    }
  }, [compareBase, editor, layout, compareChange, surface]);

  useEffect(() => {
    if (!compareBase) return;
    return () => surface?.publishRows(null);
  }, [compareBase, surface]);

  useEffect(() => {
    if (!active || editor.isDestroyed) return;
    return () => {
      if (!editor.isDestroyed) setReviewChanges(editor.view, null);
    };
  }, [active, editor]);

  useEffect(() => {
    if (!documentId) return;
    return () => {
      surface?.publishRows(null);
    };
  }, [documentId, surface]);

  useEffect(() => {
    if (!surface || editor.isDestroyed) return;
    const dom = editor.view.dom;
    const measure = () => surface.setWide(dom.clientWidth >= SIDE_BY_SIDE_MIN_PX);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(dom);
    return () => resize.disconnect();
  }, [editor, surface]);

  const focus = reviewing ? changeId : compareBase ? compareChange : null;
  const lastLayout = useRef(layout);
  useEffect(() => {
    const layoutChanged = lastLayout.current !== layout;
    lastLayout.current = layout;
    if (!focus || editor.isDestroyed) return;
    const frame = requestAnimationFrame(() => {
      const { view } = editor;
      if (!layoutChanged && caretReviewRow(view) === focus) return;
      const element = view.dom.querySelector(`[data-review-row="${CSS.escape(focus)}"]`);
      element?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [editor, focus, layout]);
  return null;
}

const noSubscription = () => () => {};
const NO_ROWS: ReadonlySet<string> = new Set();
const zeroSnapshot = () => 0;
