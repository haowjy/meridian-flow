import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type { DraftListScope } from "@meridian/contracts/drafts";
import { readSegment, type TreeListRef } from "@meridian/contracts/protocol";
import type { Work } from "@meridian/contracts/works";
import { Folder as FolderIcon, Loader2, MessageSquare } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAccountId } from "@/client/account/account-context";
import { type SourceView, useSourceView, writeSourceView } from "@/client/project-shell/store";
import { type OwnerDraftListStatus, useDraftLists } from "@/client/query/useOwnerDrafts";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { ReviewFileTarget } from "@/client/query/work-draft-files";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { DisclosureMark, LabelNote } from "@/components/ui/marks";
import { draftTreeVersion } from "@/core/project-tree/tree-version";
import { AgentFileSave } from "@/features/agents/PackageSave";
import {
  DraftNoticeLine,
  noticeAction,
  useSurfaceNotice,
} from "@/features/draft-review/CommandNotice";
import {
  type ChangeBadgeKind,
  ChangeKindBadge,
  DraftFileRow,
} from "@/features/draft-review/DraftFileRow";
import { workDraftName } from "@/features/draft-review/draft-names";
import { ReviewActions } from "@/features/draft-review/ReviewActions";
import {
  type ChangeGroup,
  groupByChangedFolder,
  groupFiles,
  groupsOf,
  landingFaultSentence,
  type WorkTreeChanges,
} from "@/features/draft-review/tree-groups";
import { folderChangeTooltip, hasApply } from "@/features/draft-review/tree-line";
import type { WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { reviewCount, useDraftsTreeChanges, useShellTreeVersion } from "../../tree-version";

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

type DraftSection = {
  draftId: string;
  heading: string | null;
  list: OwnerDraftListStatus;
  tree: WorkTreeChanges | null;
  files: readonly ReviewFileTarget[];
  folders: readonly { id: string; name: string }[];
  items: readonly ChangeItem[];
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
  const shell = useShellTreeVersion();
  const isOriginList =
    !treeList || (treeList.kind === "project" && treeList.projectId === projectId);
  const ownTree = isOriginList ? (shell?.draftId ?? null) : null;
  const replayedVersions = useMemo(
    () =>
      enabled ? draftIds.filter((id) => id !== ownTree).map((id) => draftTreeVersion(id)) : [],
    [enabled, draftIds, ownTree],
  );
  const replayed = useDraftsTreeChanges(projectId, replayedVersions, treeList);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const fold = (draftId: string, folder: string) =>
    setFolded((current) => {
      const next = new Set(current);
      const key = `${draftId}/${folder}`;
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const sections: DraftSection[] = enabled
    ? scope.drafts.flatMap((draft) => {
        const list = lists.get(draft.id);
        if (!list) return [];
        const tree =
          draft.id === ownTree ? (shell?.tree ?? null) : (replayed.get(draft.id) ?? null);
        return [
          draftSection({
            draftId: draft.id,
            heading: several ? draft.name : null,
            list,
            listFilter,
            tree,
            applying: controller.owner.applyingDraft(draft.id),
            folded: (folder) => folded.has(`${draft.id}/${folder}`),
          }),
        ];
      })
    : [];
  const files = sections.flatMap((section) => section.files);
  const changedFolders = sections.flatMap((section) => section.folders);
  const hasFiles = files.length + changedFolders.length > 0;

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
          folded={(folder) => folded.has(`${section.draftId}/${folder}`)}
          onFold={(folder) => fold(section.draftId, folder)}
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

function draftSection({
  draftId,
  heading,
  list,
  listFilter,
  tree,
  applying,
  folded,
}: {
  draftId: string;
  heading: string | null;
  list: OwnerDraftListStatus;
  listFilter?: ChangesListFilter;
  tree: WorkTreeChanges | null;
  applying: boolean;
  folded: (folder: string) => boolean;
}): DraftSection {
  const matchesList = (itemListId: string) =>
    !listFilter || (listFilter.listId !== null && itemListId === listFilter.listId);
  const listedFiles = (list.files ?? []).filter((file) => matchesList(file.item.listId));
  const visibleFolders = new Set(
    (list.folders ?? []).filter((folder) => matchesList(folder.listId)).map((folder) => folder.id),
  );
  const grouped = tree
    ? groupByChangedFolder(listedFiles, {
        ...tree,
        folders: new Set([...tree.folders].filter((id) => visibleFolders.has(id))),
      })
    : null;
  const groups = grouped ?? [{ folder: null, files: listedFiles, inner: [] }];
  const itemsOf = (group: ChangeGroup<ReviewFileTarget>, depth: number): ChangeItem[] => [
    ...(group.folder
      ? [
          {
            key: group.folder.id,
            kind: "folder" as const,
            group,
            depth,
          },
        ]
      : []),
    ...(group.folder && folded(group.folder.id)
      ? []
      : [
          ...group.files.map((file) => ({
            key: file.documentId,
            kind: "file" as const,
            file,
            depth: group.folder ? depth + 1 : 0,
          })),
          ...group.inner.flatMap((inner) => itemsOf(inner, depth + 1)),
        ]),
  ];
  return {
    draftId,
    heading,
    list,
    tree,
    files: groups.flatMap(groupFiles),
    folders: groupsOf(groups).flatMap((group) =>
      group.folder && !group.folder.fault ? [{ id: group.folder.id, name: group.folder.name }] : [],
    ),
    items: groups.flatMap((group) => itemsOf(group, 0)),
    applying,
  };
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
  folded,
  onFold,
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
  folded: (folder: string) => boolean;
  onFold: (folder: string) => void;
}) {
  const { draftId, heading, tree, applying, items } = section;
  if (!applying && items.length === 0) return null;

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
      {items.length > 0 ? (
        <ul className={cn("flex flex-col", nested ? "px-0" : "px-2")}>
          {items.map((item) => {
            if (item.kind === "folder") {
              const { group } = item;
              const folder = item.group.folder;
              if (!folder) return null;
              return (
                <FolderGroupRow
                  key={`folder:${folder.id}`}
                  folder={folder}
                  depth={item.depth}
                  open={!folded(folder.id)}
                  onToggle={() => onFold(folder.id)}
                  files={groupFiles(group)}
                />
              );
            }
            const { file } = item;
            return (
              <DraftFileRow
                key={file.documentId}
                projectId={projectId}
                draftId={draftId}
                file={file}
                depth={item.depth}
                fault={tree?.faults.get(file.documentId) ?? null}
                active={isOpen(file)}
                canApply={canApply && hasApply(file.item)}
                canDiscard={canDiscard}
                controller={controller}
                touch={touch}
                fromSidebar
                onPicked={onPicked}
              />
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
type ChangeItem = { key: string } & (
  | { kind: "folder"; group: ChangeGroup<ReviewFileTarget>; depth: number }
  | { kind: "file"; file: ReviewFileTarget; depth: number }
);

function FolderGroupRow({
  folder,
  depth,
  open,
  onToggle,
  files,
}: {
  folder: NonNullable<ChangeGroup<ReviewFileTarget>["folder"]>;
  depth: number;
  open: boolean;
  onToggle: () => void;
  files: readonly ReviewFileTarget[];
}) {
  const { name, change } = folder;
  const isCommentFolder = readSegment(name).name === COMMENT_FOLDER;
  const badgeKind: ChangeBadgeKind | null =
    change.kind === "new"
      ? "new"
      : change.kind === "deleted"
        ? "deleted"
        : change.moved || change.was
          ? "moved"
          : null;
  const trailing =
    badgeKind || files.length > 0 ? (
      <span className="inline-flex shrink-0 items-center gap-1">
        <ChangeKindBadge kind={badgeKind} />
        {files.length > 0 ? <DisclosureMark open={open} /> : null}
      </span>
    ) : undefined;
  return (
    <li data-change-folder={folder.id}>
      <ListRow
        icon={isCommentFolder ? MessageSquare : FolderIcon}
        depth={depth}
        onOpen={onToggle}
        crossedOut={change.kind === "deleted"}
        tooltip={folderChangeTooltip(change) ?? undefined}
        controlProps={files.length > 0 ? { "aria-expanded": open } : undefined}
        trailing={trailing}
        title={isCommentFolder ? t`Comments` : name}
        below={
          folder.fault ? (
            <div className="pl-1">
              <InlineErrorRow
                message={landingFaultSentence(folder.fault)}
                className="p-0 text-xs"
              />
            </div>
          ) : null
        }
      />
    </li>
  );
}
