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
import { nextDraftName } from "@/features/draft-review/draft-names";
import { useWorkDraftMenu, workDraftVersions } from "@/features/draft-review/work-draft-menu";
import { useHostDocumentPaint } from "@/features/project/DocumentReview";
import { useShellTreeVersion } from "@/features/project/tree-version";
import { escapeCssIdent } from "@/lib/css-selector";
import { holdFocus } from "@/lib/focus-follow";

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
  const { works, nameOf } = useWorks(projectId);
  const shown = paint?.draft ?? null;
  const draftOnly = useDraftOnly(projectId, shown?.draftId ?? null)(documentId);
  const workMenu = useWorkDraftMenu(projectId, shell, (draftId) => shown?.draftId === draftId);
  if (!draftable) return null;

  const draftWork = (draft: string) => works?.find((candidate) => candidate.draftId === draft);
  const draftName = (draft: string, label: string | null) => {
    const work = draftWork(draft);
    return work ? nameOf(work) : label;
  };
  const listed: DocumentDraftHint[] = [...hints];
  if (shown && !hints.some((hint) => hint.draftId === shown.draftId))
    listed.push({
      draftId: shown.draftId,
      itemKey: shown.itemKey as DocumentDraftHint["itemKey"],
      label: null,
      tree: null,
    });
  const scopeDraft = paint?.scopeDraftId ?? null;

  const selectDraft = (draftId: string, itemKey: string) => {
    setDocumentView(accountId, projectId, documentId, { pin: { draftId, itemKey } });
    followToChip(documentId);
  };
  const workEntries = workDraftVersions(
    shell?.workDrafts?.drafts ?? [],
    (draftId) => shown?.draftId === draftId,
    (draftId) => selectDraft(draftId, draftItemKey(draftId as DraftId, documentId as DocumentId)),
  );
  const workDraftIds = new Set(workEntries.map((draft) => draft.key));
  const detailOf = (hint: DocumentDraftHint | undefined) =>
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
      name: (
        <WorkIdentity
          work={draftWork(hint.draftId)}
          unavailableLabel={hint.label || t`Unnamed draft`}
        />
      ),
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
  const shownLabel = listed.find((hint) => hint.draftId === shown?.draftId)?.label ?? null;
  const workDraft = workEntries.find((draft) => draft.key === shown?.draftId);
  const outOfScope =
    shown && paint?.outOfScope && !workDraft
      ? (draftName(shown.draftId, shownLabel) ?? t`Unnamed draft`)
      : null;

  const workDraftsState = shell?.workDrafts;
  const currentDraftName =
    typeof workDraft?.name === "string"
      ? workDraft.name
      : typeof outOfScope === "string"
        ? outOfScope
        : undefined;

  return (
    <DraftSwitcher
      showing={showing}
      drafts={drafts}
      owner={outOfScope ?? (workEntries.length > 1 ? workDraft?.name : undefined)}
      currentDraftName={currentDraftName}
      onShowLive={
        draftOnly
          ? undefined
          : () => {
              setDocumentView(accountId, projectId, documentId, { version: "live" });
              followToChip(documentId);
            }
      }
      onNewDraft={
        workDraftsState?.drafts
          ? () => {
              const id = workDraftsState.create(nextDraftName(workDraftsState.drafts ?? []));
              if (id) selectDraft(id, draftItemKey(id as DraftId, documentId as DocumentId));
            }
          : undefined
      }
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
