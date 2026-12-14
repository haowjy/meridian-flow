import { type DocumentId, type DraftId, draftItemKey } from "@meridian/contracts";
import { useCallback } from "react";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { escapeCssIdent } from "@/lib/css-selector";
import type { TreeLocation } from "@/lib/tree-address";
import {
  useOpenInEditor,
  useProjectDocumentNavigationProjectId,
} from "./context/open-project-document";
import type { ReviewTarget } from "./routing/project-address";
import { useShellTreeVersion } from "./tree-version";

export type ItemLaunchTarget = {
  draftId: string;
  documentId: string;
  itemKey: string;
  contextLocation: TreeLocation;
  documentName?: string;
  draftOnly?: boolean;
  review?: ReviewTarget;
  focus?: { id: string };
  made?: true;
  replace?: true;
  background?: true;
  opener?: string;
};

export type ItemLauncherOptions = {
  to?: "main" | "editor";
  clearPageVersion?: true;
};

function fileTarget(row: ReviewFileTarget, draftId: string): ItemLaunchTarget | null {
  if (!row.contextLocation) return null;
  return {
    draftId,
    documentId: row.documentId,
    itemKey: row.item.itemKey,
    contextLocation: row.contextLocation,
    documentName: row.documentName ?? undefined,
    draftOnly: row.draftOnly,
  };
}

export function useItemLauncher(options?: ItemLauncherOptions) {
  const projectId = useProjectDocumentNavigationProjectId();
  const openInEditor = useOpenInEditor(projectId ?? undefined);
  const to = options?.to;
  const clearPageVersion = options?.clearPageVersion;
  const open = useCallback(
    (target: ItemLaunchTarget) =>
      openInEditor({
        documentId: target.documentId,
        draft: {
          draftId: target.draftId,
          itemKey: target.itemKey,
          contextLocation: target.contextLocation,
          documentName: target.documentName,
          draftOnly: target.draftOnly,
          review: target.review,
          changeId: target.review ? target.focus?.id : undefined,
        },
        ...(target.made ? { focus: true as const } : {}),
        ...(target.replace ? { replace: true as const } : {}),
        ...(target.background ? { background: true as const } : {}),
        ...(target.opener ? { opener: target.opener } : {}),
        ...(to ? { to } : {}),
        ...(clearPageVersion ? { clearPageVersion: true as const } : {}),
      }),
    [openInEditor, to, clearPageVersion],
  );
  const openDraft = useCallback(
    (target: ItemLaunchTarget) => {
      void open({ ...target, review: undefined, focus: undefined });
    },
    [open],
  );
  const openReview = useCallback(
    (target: ItemLaunchTarget) => {
      void open({ ...target, review: target.review ?? "live" }).then((outcome) => {
        if (outcome.kind === "committed") focusReviewControls(target.documentId);
      });
    },
    [open],
  );
  const openDraftFile = useCallback(
    (row: ReviewFileTarget, draftId: string) => {
      const target = fileTarget(row, draftId);
      if (target) openDraft(target);
    },
    [openDraft],
  );
  const openReviewFile = useCallback(
    (row: ReviewFileTarget, draftId: string, change?: string) => {
      const target = fileTarget(row, draftId);
      if (target) openReview(change ? { ...target, focus: { id: change } } : target);
    },
    [openReview],
  );

  return { openDraft, openReview, openDraftFile, openReviewFile };
}

export type CreatedDocument = {
  documentId: string;
  contextLocation: TreeLocation;
  documentName?: string;
  opener?: string;
};

export function useOpenCreatedDocument(
  draftId?: string | null,
  options?: ItemLauncherOptions,
): (document: CreatedDocument, live: () => Promise<void>, opened?: () => void) => Promise<void> {
  const shell = useShellTreeVersion();
  const { openDraft } = useItemLauncher(options);
  const shown = draftId === undefined ? (shell?.version.view.draft ?? null) : draftId;
  return useCallback(
    async (document, live, opened) => {
      if (!shown || document.contextLocation.scheme !== "space") return live();
      openDraft({
        draftId: shown,
        documentId: document.documentId,
        itemKey: draftItemKey(shown as DraftId, document.documentId as DocumentId),
        contextLocation: document.contextLocation,
        documentName: document.documentName,
        ...(document.opener ? { opener: document.opener } : {}),
        draftOnly: true,
        made: true,
      });
      opened?.();
    },
    [shown, openDraft],
  );
}

export function focusReviewControls(documentId: string): void {
  let frames = 30;
  const attempt = () => {
    const bar = document.querySelector<HTMLElement>(
      `[data-review-bar="${escapeCssIdent(documentId)}"]`,
    );
    const target =
      bar?.querySelector<HTMLElement>("[data-review-stepper]") ??
      bar?.querySelector<HTMLElement>(":scope > button:last-of-type");
    if (target) target.focus();
    else if (--frames > 0) requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
