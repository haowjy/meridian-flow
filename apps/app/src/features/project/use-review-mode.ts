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
import type { CompareBase } from "./routing/project-address";
import { type DocumentPaint, useOwnerDraftRows } from "./views";

export type DraftAddressAdmission = "pending" | "admitted" | "followed" | "unavailable" | "failed";

export type MainReviewAddress = {
  documentId: string | undefined;
  itemKey: string | undefined;
  review: boolean | undefined;
  compare: CompareBase | undefined;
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
  const explicit = Boolean(main?.review || side?.review);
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
    if (explicit) surface.setCleanKey(null);
  }, [explicit, surface]);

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
  const reviewing = explicit || defaultActive;
  const localChangeId = scopeKey && localChange?.scope === scopeKey ? localChange.id : null;
  const changeId = explicit ? ((main ? main.changeId : side?.changeId) ?? null) : localChangeId;

  return useMemo((): ReviewMode | null => {
    if (!documentId || !draft || !reviewing || !scopeKey) return null;
    const base = {
      projectId,
      documentId,
      draftId: draft.draftId,
      itemKey: draft.itemKey,
      changeId,
      listed,
    };
    const write = (next: { review?: true; changeId?: string }) =>
      navigateDocument(accountId, projectId, {
        documentId,
        ...(slot?.workId ? { workId: slot.workId } : {}),
        ...(slot?.rootThreadId ? { rootThreadId: slot.rootThreadId } : {}),
        ...(slot?.mount ? { mount: slot.mount } : {}),
        ...next,
      });

    if (explicit && controls) {
      return {
        ...base,
        close: () => {
          surface.setCleanKey(scopeKey);
          controls.close();
        },
        focus: controls.focus,
      };
    }

    if (explicit) {
      return {
        ...base,
        close: () => {
          surface.setCleanKey(scopeKey);
          write({});
        },
        focus: (id) => write({ review: true, changeId: id }),
      };
    }

    return {
      ...base,
      close: () => surface.setCleanKey(scopeKey),
      focus: (id) => setLocalChange({ scope: scopeKey, id }),
    };
  }, [
    accountId,
    projectId,
    documentId,
    draft,
    scopeKey,
    reviewing,
    explicit,
    changeId,
    listed,
    controls,
    surface,
    slot?.workId,
    slot?.rootThreadId,
    slot?.mount,
  ]);
}
