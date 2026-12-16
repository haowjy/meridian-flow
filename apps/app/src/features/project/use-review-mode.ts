import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { useAccountId } from "@/client/account/account-context";
import { navigateDocument, useLastShownDocument } from "@/client/project-shell/store";
import type { ReviewMode, ReviewSurface } from "@/features/draft-review/review-mode";
import { useOptionalPanePlace } from "./pane-place";
import type { MainReviewControls } from "./routing/main-review";
import type { ReviewTarget } from "./routing/project-address";
import { type DocumentPaint, useOwnerDraftRows } from "./views";

export type DraftAddressAdmission = "pending" | "admitted" | "followed" | "unavailable" | "failed";

export type MainReviewAddress = {
  documentId: string | undefined;
  itemKey: string | undefined;
  review: ReviewTarget | undefined;
  changeId: string | undefined;
  controls: MainReviewControls | undefined;
};
export const MainReviewAddressContext = createContext<MainReviewAddress | null>(null);

export function useHostReviewMode(
  projectId: string,
  documentId: string | null,
  paint: DocumentPaint,
  surface: ReviewSurface,
): ReviewMode | null {
  const accountId = useAccountId();
  const place = useOptionalPanePlace();
  const address = useContext(MainReviewAddressContext);
  const slot = useLastShownDocument(accountId, projectId);
  const draft = paint.draft;
  const main =
    place === "main" &&
    address?.review &&
    address.controls &&
    address.documentId === documentId &&
    address.itemKey === draft?.itemKey
      ? address
      : null;
  const side = place === "side" && slot?.review && slot.documentId === documentId ? slot : null;
  const explicitTarget = main?.review ?? side?.review ?? null;
  const controls = main?.controls ?? null;

  const cleanKey = useSyncExternalStore(
    surface.subscribe,
    () => surface.cleanKey,
    () => null,
  );
  const hasRows = useSyncExternalStore(
    surface.subscribe,
    () => (surface.rows?.length ?? 0) > 0,
    () => false,
  );
  const [localChange, setLocalChange] = useState<{ scope: string; id: string } | null>(null);

  const draftId = draft?.draftId ?? null;
  const scopeKey = documentId && draftId ? `${documentId}:${draftId}` : null;
  const clean = Boolean(scopeKey && cleanKey === scopeKey);

  // An explicit review launch (e.g. from sidebar Changes or URL) exits clean view.
  useEffect(() => {
    if (explicitTarget) surface.setCleanKey(null);
  }, [explicitTarget, surface]);

  const rows = useOwnerDraftRows(projectId, draftId);
  const listed =
    rows.status === "loading"
      ? null
      : rows.rows.some((row) => row.documentId === documentId && row.pending);

  // When a draft settles to zero changes, clear clean so future edits appear automatically.
  useEffect(() => {
    if (clean && !hasRows && listed === false) surface.setCleanKey(null);
  }, [clean, hasRows, listed, surface]);

  const defaultActive = Boolean(documentId && draft && !clean && (listed === true || hasRows));
  const target: ReviewTarget | null = explicitTarget ?? (defaultActive ? "live" : null);
  const localChangeId = scopeKey && localChange?.scope === scopeKey ? localChange.id : null;
  const changeId = explicitTarget
    ? ((main ? main.changeId : side?.changeId) ?? null)
    : localChangeId;

  return useMemo((): ReviewMode | null => {
    if (!documentId || !draft || !target || !scopeKey) return null;
    const base = {
      projectId,
      documentId,
      draftId: draft.draftId,
      itemKey: draft.itemKey,
      target,
      changeId,
      listed,
    };
    const write = (next: { review?: string; changeId?: string }) =>
      navigateDocument(accountId, projectId, {
        documentId,
        ...(slot?.workId ? { workId: slot.workId } : {}),
        ...(slot?.rootThreadId ? { rootThreadId: slot.rootThreadId } : {}),
        ...(slot?.mount ? { mount: slot.mount } : {}),
        ...next,
      });

    if (explicitTarget && controls) {
      return {
        ...base,
        close: () => {
          surface.setCleanKey(scopeKey);
          controls.close();
        },
        focus: controls.focus,
        retarget: controls.retarget,
      };
    }

    if (explicitTarget) {
      return {
        ...base,
        close: () => {
          surface.setCleanKey(scopeKey);
          write({});
        },
        focus: (id) => write({ review: target, changeId: id }),
        retarget: (review) => write({ review }),
      };
    }

    return {
      ...base,
      close: () => surface.setCleanKey(scopeKey),
      focus: (id) => setLocalChange({ scope: scopeKey, id }),
      retarget: () => {},
    };
  }, [
    accountId,
    projectId,
    documentId,
    draft,
    scopeKey,
    target,
    explicitTarget,
    changeId,
    listed,
    controls,
    surface,
    slot?.workId,
    slot?.rootThreadId,
    slot?.mount,
  ]);
}
