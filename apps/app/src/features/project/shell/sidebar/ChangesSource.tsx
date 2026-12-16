import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftListScope } from "@meridian/contracts/drafts";
import { workDraftName } from "@meridian/contracts/drafts";
import type { TreeListRef } from "@meridian/contracts/protocol";
import type { Work } from "@meridian/contracts/works";
import { Loader2 } from "lucide-react";
import { type ReactNode, useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useAccountId } from "@/client/account/account-context";
import { type SourceView, useSourceView, writeSourceView } from "@/client/project-shell/store";
import { type OwnerDraftListStatus, useDraftLists } from "@/client/query/useOwnerDrafts";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine } from "@/components/ui/list-row";
import { LabelNote } from "@/components/ui/marks";
import { AgentFileSave } from "@/features/agents/PackageSave";
import {
  DraftNoticeLine,
  noticeAction,
  useSurfaceNotice,
} from "@/features/draft-review/CommandNotice";
import {
  type DraftChangeGroups,
  DraftChangeList,
  EMPTY_DRAFT_CHANGE_GROUPS,
  useDraftChangeGroups,
} from "@/features/draft-review/DraftChangeList";
import { ReviewActions } from "@/features/draft-review/ReviewActions";
import { hasApply } from "@/features/draft-review/tree-line";
import type { WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { reviewCount, useShellTreeVersion } from "../../tree-version";

export const listPendingCount = (scope: DraftListScope): number =>
  scope.pendingDocumentCount + scope.pendingFolderCount;

export function useSourceViewState(
  projectId: string,
  sourceKey: string,
  work: Work | null,
): [SourceView, (next: SourceView) => void] {
  const accountId = useAccountId();
  const workId = work?.id ?? null;
  const stored = useSourceView(accountId, projectId, sourceKey, workId ?? "");
  const setView = useCallback(
    (next: SourceView) => writeSourceView(accountId, projectId, sourceKey, next, workId),
    [accountId, projectId, sourceKey, workId],
  );
  return [work ? stored : "files", setView];
}

export function SourceViewToggle({
  filesLabel,
  view,
  onChange,
  count,
  spaceName,
}: {
  filesLabel: string;
  view: SourceView;
  onChange: (next: SourceView) => void;
  count: number;
  /** Names the Space when several switches share a list, so each has its own accessible name. */
  spaceName?: string;
}) {
  return view === "files" ? (
    <Button
      variant="quiet"
      size="xs"
      aria-label={spaceName ? t`Changes in ${spaceName}` : undefined}
      onClick={() => onChange("changes")}
    >
      {t`Changes`}
      {count > 0 ? <LabelNote className="tabular-nums">{count}</LabelNote> : null}
    </Button>
  ) : (
    <Button
      variant="quiet"
      size="xs"
      aria-label={spaceName ? t`Files in ${spaceName}` : undefined}
      onClick={() => onChange("files")}
    >
      {filesLabel}
    </Button>
  );
}

export type ChangesScope = {
  work: Work | null;
  draftId: string;
  drafts: readonly { id: string; name: string | null }[];
  count: number;
  space: DraftListScope | null;
  personal: DraftListScope | null;
  attached: readonly DraftListScope[];
  spaceCount: number;
  personalCount: number;
  attachedCount: number;
};

export function useChangesScope(projectId: string): ChangesScope {
  const { personalMount } = useSpaceMounts(projectId);
  const personalSpaceId = personalMount?.targetSpaceId ?? null;
  const shell = useShellTreeVersion();
  const work = shell?.work ?? null;
  const draftId = shell?.draftId ?? "";
  const workDrafts = shell?.workDrafts?.drafts;
  const drafts = useMemo(
    () =>
      workDrafts && workDrafts.length > 1
        ? workDrafts.map((draft) => ({ id: draft.id, name: workDraftName(draft) }))
        : draftId
          ? [{ id: draftId, name: null }]
          : [],
    [workDrafts, draftId],
  );
  const draftIds = useMemo(() => drafts.map((draft) => draft.id), [drafts]);
  const draftLists = useDraftLists(projectId, draftIds, { enabled: draftIds.length > 0 });
  return useMemo(() => {
    const count = reviewCount(shell, work);
    const byList = new Map<string, DraftListScope>();
    for (const status of draftLists.values()) {
      for (const entry of status.lists ?? []) {
        const existing = byList.get(entry.listId);
        if (existing) {
          byList.set(entry.listId, {
            ...existing,
            pendingDocumentCount: existing.pendingDocumentCount + entry.pendingDocumentCount,
            pendingFolderCount: existing.pendingFolderCount + entry.pendingFolderCount,
            canApply: existing.canApply && entry.canApply,
            canDiscard: existing.canDiscard && entry.canDiscard,
          });
        } else {
          byList.set(entry.listId, { ...entry });
        }
      }
    }
    const summaries = [...byList.values()];
    const space = summaries.find((entry) => entry.scope === "space") ?? null;
    const personal = personalSpaceId
      ? (summaries.find(
          (entry) => entry.scope === "attached" && entry.targetSpaceId === personalSpaceId,
        ) ?? null)
      : null;
    const attached = summaries.filter(
      (entry) => entry.scope === "attached" && entry.targetSpaceId !== personalSpaceId,
    );
    const spaceCount = space ? listPendingCount(space) : 0;
    const personalCount = personal ? listPendingCount(personal) : 0;
    const attachedCount = attached.reduce((sum, entry) => sum + listPendingCount(entry), 0);
    return {
      work,
      draftId,
      drafts,
      count,
      space,
      personal,
      attached,
      spaceCount,
      personalCount,
      attachedCount,
    };
  }, [work, draftId, drafts, draftLists, personalSpaceId, shell]);
}

type DraftSection = DraftChangeGroups & {
  draftId: string;
  heading: string | null;
  list: OwnerDraftListStatus;
  applying: boolean;
};

export type ChangesListFilter = {
  listId: string | null;
};

export type SpaceChangesView = {
  actions: ReactNode;
  body: ReactNode;
};

export function useSpaceChangesView({
  projectId,
  scope,
  controller,
  isOpen,
  onPicked,
  listFilter,
  treeList,
  canApply = false,
  canDiscard = false,
  nested = false,
  collapseBelow = "sm",
  enabled = true,
}: {
  projectId: string;
  scope: ChangesScope;
  controller: WorkDraftCommands;
  isOpen: (file: ReviewFileTarget) => boolean;
  onPicked?: () => void;
  listFilter?: ChangesListFilter;
  treeList?: TreeListRef | null;
  canApply?: boolean;
  canDiscard?: boolean;
  nested?: boolean;
  collapseBelow?: "sm" | "md";
  enabled?: boolean;
}): SpaceChangesView {
  useSyncExternalStore(
    controller.owner.subscribe,
    controller.owner.snapshot,
    controller.owner.snapshot,
  );
  const touch = useCoarsePointer();
  const several = scope.drafts.length > 1;
  const draftsKey = scope.drafts.map((draft) => draft.id).join();
  const draftIds = useMemo(() => (draftsKey ? draftsKey.split(",") : []), [draftsKey]);
  const lists = useDraftLists(projectId, draftIds, { enabled: enabled && draftIds.length > 0 });
  const isOriginList =
    !treeList || (treeList.kind === "project" && treeList.projectId === projectId);
  const grouped = useDraftChangeGroups({
    projectId,
    lists,
    listFilter,
    treeList,
    enabled,
  });
  const sections: DraftSection[] = enabled
    ? scope.drafts.flatMap((draft) => {
        const list = lists.get(draft.id);
        if (!list) return [];
        const changes = grouped.get(draft.id) ?? EMPTY_DRAFT_CHANGE_GROUPS;
        return [
          {
            draftId: draft.id,
            heading: several ? draft.name : null,
            list,
            ...changes,
            applying: controller.owner.applyingDraft(draft.id),
          },
        ];
      })
    : [];
  const files = sections.flatMap((section) => section.files);
  const changedFolders = sections.flatMap((section) =>
    section.folders.filter((folder) => !folder.fault),
  );
  const hasFiles =
    files.length + sections.reduce((sum, section) => sum + section.folders.length, 0) > 0;

  const notice = useSurfaceNotice(controller.noticeKeys, "changes");
  const save = notice?.kind === "applied" ? notice.documents[0]?.location : null;
  const listRef = useRef<HTMLDivElement>(null);
  useFocusSuccession(listRef, enabled, noticeAction);
  const status = sections.some((section) => section.list.status === "loading")
    ? "loading"
    : sections.find((section) => section.list.status === "error")?.list;
  const [onlyFolder] = changedFolders;
  const canApplyAll = canApply && files.every((file) => hasApply(file.item));
  const spaceActions =
    hasFiles && (canDiscard || canApplyAll) ? (
      <ReviewActions
        scope="all"
        density="full"
        collapseBelow={nested ? undefined : collapseBelow}
        touch={touch}
        disabled={controller.dispositionLocked}
        className={nested && !touch ? "gap-1" : undefined}
        onDiscard={
          canDiscard
            ? () => {
                void controller.pressDraft(
                  "discard",
                  files.length === 0 && changedFolders.length === 1 && onlyFolder
                    ? onlyFolder.name
                    : null,
                );
              }
            : undefined
        }
        onApply={canApplyAll ? () => void controller.pressDraft("apply") : undefined}
      />
    ) : null;

  const hasSection = hasFiles || sections.some((section) => section.applying);
  const loadingChanges = !hasSection && status === "loading" && isOriginList && scope.count > 0;
  const loadError = !hasSection && status && status !== "loading" && isOriginList ? status : null;
  const showInlineActions = Boolean((touch || nested) && spaceActions);

  const body = (
    <div
      ref={listRef}
      data-space-changes={listFilter?.listId ?? projectId}
      className="flex flex-col"
    >
      {notice ? <DraftNoticeLine notice={notice} /> : null}
      {save ? <AgentFileSave projectId={projectId} scheme={save.scheme} path={save.path} /> : null}
      {showInlineActions ? (
        <div className={cn("flex items-center justify-end pb-1", nested ? "mx-0 pt-1" : "mx-2")}>
          {spaceActions}
        </div>
      ) : null}
      {sections.map((section) => (
        <DraftChangesSection
          key={section.draftId}
          projectId={projectId}
          section={section}
          controller={controller}
          canApply={canApply}
          canDiscard={canDiscard}
          nested={nested}
          touch={touch}
          isOpen={isOpen}
          onPicked={onPicked}
        />
      ))}
      {loadingChanges ? (
        <div className={nested ? "px-0" : "px-2"}>
          <ListLine iconSlot status>
            <Trans>Loading changes…</Trans>
          </ListLine>
        </div>
      ) : loadError ? (
        <InlineErrorRow
          message={t`Changes couldn’t load.`}
          onRetry={loadError.refetch}
          actionLabel={t`Retry changes`}
        />
      ) : !hasSection ? (
        <div className={nested ? "px-0" : "px-2"}>
          <ListLine iconSlot>
            <Trans>No changes yet.</Trans>
          </ListLine>
        </div>
      ) : null}
    </div>
  );

  return { actions: touch || nested ? null : spaceActions, body };
}

function DraftChangesSection({
  projectId,
  section,
  controller,
  canApply,
  canDiscard,
  nested,
  touch,
  isOpen,
  onPicked,
}: {
  projectId: string;
  section: DraftSection;
  controller: WorkDraftCommands;
  canApply: boolean;
  canDiscard: boolean;
  nested: boolean;
  touch: boolean;
  isOpen: (file: ReviewFileTarget) => boolean;
  onPicked?: () => void;
}) {
  const { draftId, heading, applying, groups, faults, files, folders } = section;
  if (!applying && files.length === 0 && folders.length === 0) return null;

  return (
    <section aria-label={heading ?? undefined} data-draft-changes={draftId}>
      {heading ? (
        <h4 className="truncate px-4 pt-2 pb-0.5 text-xs font-medium text-muted-foreground">
          {heading}
        </h4>
      ) : null}
      {applying ? (
        <div className={nested ? "px-0" : "px-2"}>
          <ListLine iconSlot status>
            <span className="inline-flex items-center gap-1.5">
              <Loader2 className="size-3 animate-spin" aria-hidden />
              <Trans>Applying</Trans>
            </span>
          </ListLine>
        </div>
      ) : null}
      <DraftChangeList
        projectId={projectId}
        draftId={draftId}
        groups={groups}
        faults={faults}
        controller={controller}
        touch={touch}
        className={cn("flex flex-col", nested ? "px-0" : "px-2")}
        isOpen={isOpen}
        canApply={canApply}
        canDiscard={canDiscard}
        fromSidebar
        onPicked={onPicked}
      />
    </section>
  );
}
