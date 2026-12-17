import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type DocumentId, type DraftId, draftItemKey } from "@meridian/contracts";
import type { DocumentDraftHint } from "@meridian/contracts/drafts";
import { useAccountId } from "@/client/account/account-context";
import { setDocumentView } from "@/client/project-shell/document-views";
import { useDocumentDraftHints } from "@/client/query/useDocumentDraftHints";
import { useDraftOnly } from "@/client/query/useOwnerDrafts";
import { useWorks } from "@/client/query/useWorks";
import type { OpenDocument } from "@/client/stores";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import { DraftSwitcher } from "@/features/draft-review/DraftSwitcher";
import { useWorkDraftMenu } from "@/features/draft-review/work-draft-menu";
import { useHostDocumentPaint } from "@/features/project/DocumentReview";
import { useShellTreeVersion } from "@/features/project/tree-version";
import { escapeCssIdent } from "@/lib/css-selector";
import { holdFocus } from "@/lib/focus-follow";

/** A hint, or the shown draft when it changes nothing in this document. */
type Listed = Pick<DocumentDraftHint, "draftId" | "itemKey" | "tree"> &
  Partial<Pick<DocumentDraftHint, "workId" | "workName" | "draftName">>;

export function DocumentVersionMenu({
  projectId,
  document,
  touch = false,
}: {
  projectId: string;
  document: OpenDocument;
  touch?: boolean;
}) {
  const { documentId } = document;
  const draftable = document.kind !== "new" && document.mountAlias == null;
  const accountId = useAccountId();
  const paint = useHostDocumentPaint();
  const shell = useShellTreeVersion();
  const hints = useDocumentDraftHints(projectId, documentId, { enabled: draftable });
  const { works } = useWorks(projectId);
  const shown = paint?.draft ?? null;
  const draftOnly = useDraftOnly(projectId, shown?.draftId ?? null)(documentId);
  const selectDraft = (draftId: string, itemKey: string) => {
    setDocumentView(accountId, projectId, documentId, { pin: { draftId, itemKey } });
    followToChip(documentId);
  };
  const workMenu = useWorkDraftMenu(
    projectId,
    shell,
    shown?.draftId ?? null,
    (id) => selectDraft(id, draftItemKey(id as DraftId, documentId as DocumentId)),
    () => setDocumentView(accountId, projectId, documentId, null),
  );
  if (!draftable) return null;

  const listed: Listed[] = [...hints];
  if (shown && !hints.some((hint) => hint.draftId === shown.draftId))
    listed.push({
      draftId: shown.draftId,
      itemKey: shown.itemKey as DocumentDraftHint["itemKey"],
      tree: null,
    });
  const scopeDraft = paint?.scopeDraftId ?? null;

  const workEntries = workMenu?.drafts ?? [];
  const workDraftIds = new Set(workEntries.map((draft) => draft.key));
  const detailOf = (hint: Listed | undefined) =>
    hint?.tree ? (
      "deleted" in hint.tree ? (
        <Trans>Deletes this document</Trans>
      ) : (
        <Trans>Moves it to {hint.tree.movedTo.path}</Trans>
      )
    ) : undefined;
  const hinted = listed
    .filter((hint) => !workDraftIds.has(hint.draftId))
    .map((hint) => ({
      key: hint.itemKey,
      name: hint.draftName ?? t`Unnamed draft`,
      note: hint.workName ? (
        <WorkIdentity
          work={works?.find((work) => work.id === hint.workId)}
          unavailableLabel={hint.workName}
        />
      ) : undefined,
      detail: detailOf(hint),
      current: shown?.draftId === hint.draftId,
      scope: hint.draftId === scopeDraft,
      onSelect: () => selectDraft(hint.draftId, hint.itemKey),
    }));
  const drafts = [
    ...workEntries.map((draft) => ({
      ...draft,
      detail: detailOf(listed.find((hint) => hint.draftId === draft.key)),
    })),
    ...hinted,
  ];
  const showing = paint?.draft ? "draft" : "live";
  if (showing === "live" && drafts.length === 0) return null;
  const workDraft = workEntries.find((draft) => draft.key === shown?.draftId);
  const currentDraftName = workDraft
    ? workMenu?.currentName
    : shown && paint?.outOfScope
      ? (listed.find((hint) => hint.draftId === shown.draftId)?.draftName ?? t`Unnamed draft`)
      : undefined;

  return (
    <DraftSwitcher
      showing={showing}
      drafts={drafts}
      currentDraftName={currentDraftName}
      onShowLive={
        draftOnly
          ? undefined
          : () => {
              setDocumentView(accountId, projectId, documentId, { version: "live" });
              followToChip(documentId);
            }
      }
      onNewDraft={workMenu?.onNewDraft}
      onDeleteDraft={workDraft ? workMenu?.onDeleteDraft : undefined}
      touch={touch}
    />
  );
}

function followToChip(documentId: string) {
  holdFocus(() =>
    document.querySelector<HTMLElement>(
      `[data-project-host="document:${escapeCssIdent(documentId)}"] [data-version-chip]`,
    ),
  );
}
