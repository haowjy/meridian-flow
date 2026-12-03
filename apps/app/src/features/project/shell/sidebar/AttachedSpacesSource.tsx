import { plural, t } from "@lingui/core/macro";
import { Plural, Trans } from "@lingui/react/macro";
import type { DraftListScope } from "@meridian/contracts/drafts";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { Link2, Lock, Pencil, Plus, Unlink } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useDraftCommandOwner } from "@/client/account/account-context";
import { listNoticeKey, workNoticeKey } from "@/client/draft-commands/draft-notices";
import { useProjectListStatus } from "@/client/query/useProjectList";
import {
  useDetachSpaceMount,
  useMountedTreeView,
  useSpaceMounts,
  useUpdateSpaceMount,
} from "@/client/query/useSpaceMounts";
import { useMountEditable, useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import type { RowMenu } from "@/components/ui/row-menu";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeFile } from "@/core/project-tree/tree-view";
import { usePressCommands } from "@/features/draft-review/usePressCommands";
import {
  TreeChildren,
  type TreeEnv,
  TreeEnvProvider,
  TreeGroup,
} from "../../context/ContextTreeRows";
import { parentContextEntryPath } from "../../context/context-entry-name";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { DropRegion } from "../../context/tree-drop/DropRegion";
import { useTreeDropTarget } from "../../context/tree-drop/tree-drop";
import { treeFolderIds } from "../../context/tree-expansion-state";
import type { EntryCapabilities } from "../../context/use-entry-interaction";
import { useTreeExpansion } from "../../context/use-tree-expansion";
import { NOWHERE, treePlace, useTreeNoticeWords } from "../../context/use-tree-notice-words";
import { useShellTreeVersion } from "../../tree-version";
import { useShownDraft } from "../../views";
import { AttachSpaceDialog } from "./AttachSpaceDialog";
import { type ChangesScope, ChangesSource, listPendingCount } from "./ChangesSource";
import { type SourceDrop, SourcePane } from "./SourcePane";

const MOUNTED_CAPABILITIES: EntryCapabilities = ["copy"];
const EMPTY_OWNER = { workId: null } as const;

export function AttachedSpacesSource({
  projectId,
  chatThreadId,
  activeDocumentId,
  activeMountAlias,
  changes,
  onSelectFile,
  onPicked,
  onMountedArea,
  drop,
}: {
  projectId: string;
  chatThreadId: string | null;
  activeDocumentId: string | null;
  activeMountAlias: string | null;
  changes: ChangesScope;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onPicked?: () => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
  drop: SourceDrop;
}) {
  const { mounts, isLoading, isError } = useSpaceMounts(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const [attachOpen, setAttachOpen] = useState(false);
  const openAttach = () => setAttachOpen(true);

  const { notices } = useDraftCommandOwner();
  const noticeRevision = useSyncExternalStore(
    notices.subscribe,
    notices.snapshot,
    notices.snapshot,
  );
  const mountedTargetIds = useMemo(
    () => new Set(mounts.map((mount) => mount.targetSpaceId)),
    [mounts],
  );
  const detachedScopes = useMemo(() => {
    void noticeRevision;
    const noticeBases = [
      ...changes.drafts.map((draft) => draft.id),
      ...(changes.work ? [workNoticeKey(changes.work.id)] : []),
    ];
    const byId = new Map<string, DraftListScope>();
    for (const entry of changes.attached) {
      if (
        entry.targetSpaceId !== null &&
        !mountedTargetIds.has(entry.targetSpaceId) &&
        listPendingCount(entry) > 0
      ) {
        byId.set(entry.listId, entry);
      }
    }
    for (const notice of notices.forProject(projectId)) {
      if (!notice.listId || !notice.targetSpaceId) continue;
      if (mountedTargetIds.has(notice.targetSpaceId) || byId.has(notice.listId)) continue;
      const matchesScope = noticeBases.some(
        (base) => listNoticeKey(base, notice.listId) === notice.draftId,
      );
      if (!matchesScope) continue;
      byId.set(notice.listId, {
        listId: notice.listId,
        scope: "attached",
        targetSpaceId: notice.targetSpaceId,
        pendingDocumentCount: 0,
        pendingFolderCount: 0,
        canApply: false,
        canDiscard: false,
        saw: null,
      });
    }
    return [...byId.values()];
  }, [
    projectId,
    changes.attached,
    changes.drafts,
    changes.work,
    mountedTargetIds,
    notices,
    noticeRevision,
  ]);

  const { projects } = useProjectListStatus();
  const spaceNameOf = (targetSpaceId: string | null) =>
    (targetSpaceId ? projects?.find((space) => space.id === targetSpaceId)?.title : null) ??
    t`Detached space`;

  const attachedByTarget = useMemo(() => {
    const map = new Map<string, DraftListScope>();
    for (const entry of changes.attached) {
      if (entry.targetSpaceId) map.set(entry.targetSpaceId, entry);
    }
    return map;
  }, [changes.attached]);

  return (
    <>
      <SourcePane
        label={t`Attached spaces`}
        drop={drop}
        actions={
          canEditSpace ? (
            <IconButton
              size="sm"
              label={t`Attach space…`}
              tooltipSide="bottom"
              onClick={openAttach}
            >
              <Plus aria-hidden />
            </IconButton>
          ) : undefined
        }
      >
        <div className="px-2">
          {isError ? (
            <InlineErrorRow message={t`Couldn't load attached spaces.`} />
          ) : isLoading ? (
            <ListLine iconSlot status>
              <Trans>Loading…</Trans>
            </ListLine>
          ) : mounts.length === 0 && detachedScopes.length === 0 ? (
            <div className="px-1">
              <ListLine>
                <Trans>No spaces attached</Trans>
              </ListLine>
              {canEditSpace ? (
                <Button variant="quiet" size="xs" onClick={openAttach}>
                  <Trans>Attach space…</Trans>
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {mounts.map((mount) => (
                <AttachedSpaceRow
                  key={mount.nodeId}
                  projectId={projectId}
                  chatThreadId={chatThreadId}
                  mount={mount}
                  changes={changes}
                  listScope={attachedByTarget.get(mount.targetSpaceId) ?? null}
                  activeDocumentId={activeMountAlias === mount.alias ? activeDocumentId : null}
                  onSelectFile={onSelectFile}
                  onPicked={onPicked}
                  onMountedArea={onMountedArea}
                />
              ))}
              {detachedScopes.map((entry) => (
                <DetachedSpaceChangesRow
                  key={entry.listId}
                  projectId={projectId}
                  chatThreadId={chatThreadId}
                  name={spaceNameOf(entry.targetSpaceId)}
                  changes={changes}
                  listScope={entry}
                  activeDocumentId={activeDocumentId}
                  onPicked={onPicked}
                />
              ))}
            </>
          )}
        </div>
      </SourcePane>
      {canEditSpace ? (
        <AttachSpaceDialog
          projectId={projectId}
          attached={mounts}
          open={attachOpen}
          onOpenChange={setAttachOpen}
        />
      ) : null}
    </>
  );
}

function AttachedSpaceRow({
  projectId,
  chatThreadId,
  mount,
  changes,
  listScope,
  activeDocumentId,
  onSelectFile,
  onPicked,
  onMountedArea,
}: {
  projectId: string;
  chatThreadId: string | null;
  mount: SpaceMountSummary;
  changes: ChangesScope;
  listScope: DraftListScope | null;
  activeDocumentId: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onPicked?: () => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
}) {
  const {
    editable: effectiveEditable,
    canEditSpace,
    canEditTarget,
  } = useMountEditable(projectId, mount);
  const pendingCount = listScope ? listPendingCount(listScope) : 0;
  const [open, setOpen] = useState(activeDocumentId !== null || pendingCount > 0);
  const [confirmDetach, setConfirmDetach] = useState(false);
  const shell = useShellTreeVersion();
  const version = shell?.version ?? LIVE_VERSION;
  const drafting = shell?.showing === "draft";
  const treeState = useMountedTreeView(mount, { version });
  const { tree, isComplete, isError } = treeState;
  const updateMount = useUpdateSpaceMount(projectId);
  const detachMount = useDetachSpaceMount(projectId);
  const shownDraft = useShownDraft(projectId, chatThreadId);
  const draftIds = useMemo(() => changes.drafts.map((draft) => draft.id), [changes.drafts]);
  const treeList = useMemo(
    () => ({ kind: "project" as const, projectId: mount.targetSpaceId }),
    [mount.targetSpaceId],
  );
  const commands = usePressCommands({
    projectId,
    work: changes.work,
    drafts: draftIds,
    surface: "changes",
    listId: listScope?.listId ?? null,
    treeList,
    targetSpaceId: mount.targetSpaceId,
  });
  const listFilter = useMemo(() => ({ listId: listScope?.listId ?? null }), [listScope?.listId]);

  useEffect(() => {
    if (activeDocumentId) setOpen(true);
  }, [activeDocumentId]);

  useEffect(() => {
    if (!tree) {
      onMountedArea(mount.nodeId, null);
      return;
    }
    onMountedArea(mount.nodeId, {
      scheme: "space",
      mountAlias: mount.alias,
      name: mount.targetName,
      owner: EMPTY_OWNER,
      tree,
      writable: effectiveEditable,
      ...(effectiveEditable && drafting && shell
        ? {
            view: {
              kind: "draft" as const,
              draft: shell.draftId,
            },
          }
        : {}),
    });
    return () => onMountedArea(mount.nodeId, null);
  }, [
    mount.nodeId,
    mount.alias,
    mount.targetName,
    effectiveEditable,
    drafting,
    shell,
    tree,
    onMountedArea,
  ]);

  const folderIds = useMemo(() => {
    if (!tree || !isComplete) return null;
    return treeFolderIds((parentId) =>
      tree
        .children(parentId ?? tree.root.entryId)
        .filter((entry) => entry.kind === "dir")
        .map((entry) => entry.entryId),
    );
  }, [tree, isComplete]);

  const { isExpanded, toggleEntry, setExpandedEntryIds } = useTreeExpansion(
    projectId,
    `editor:mount:${mount.nodeId}`,
    folderIds,
  );

  const activeLocationPath = activeDocumentId
    ? (tree?.findDocument(activeDocumentId)?.path ?? null)
    : null;
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    if (!activeLocationPath || !tree) {
      revealed.current = null;
      return;
    }
    if (revealed.current === activeLocationPath) return;
    revealed.current = activeLocationPath;
    const parentPath = parentContextEntryPath(activeLocationPath);
    const segments = parentPath.split("/").filter(Boolean);
    if (segments.length === 0) return;
    setExpandedEntryIds((current) => {
      const next = { ...current };
      for (let at = 1; at <= segments.length; at += 1) {
        const folder = tree.findFolder(segments.slice(0, at).join("/"));
        if (folder) next[folder.entryId] = true;
      }
      return next;
    });
  }, [activeLocationPath, tree, setExpandedEntryIds]);

  const drawn = useMemo(() => (tree ? treePlace(tree, isExpanded) : NOWHERE), [tree, isExpanded]);
  const notices = useTreeNoticeWords(projectId, drawn);

  const env = useMemo<TreeEnv | null>(
    () =>
      tree
        ? {
            projectId,
            owner: EMPTY_OWNER,
            scheme: "space",
            capabilities: MOUNTED_CAPABILITIES,
            activeDocumentId,
            onSelectFile: (scheme, file) => {
              notices.end();
              onSelectFile(scheme, file);
            },
            notices,
            onRequestDelete: () => undefined,
            tree,
            isExpanded,
            toggleEntry,
          }
        : null,
    [projectId, tree, activeDocumentId, onSelectFile, notices, isExpanded, toggleEntry],
  );

  const dropTarget = useMemo(
    () => ({
      scheme: "space" as const,
      treeRootId: tree?.root.entryId ?? `mount:${mount.nodeId}`,
      folder: null,
    }),
    [tree?.root.entryId, mount.nodeId],
  );
  const drop = useTreeDropTarget(dropTarget, {
    reveal: () => setOpen(true),
  });

  const canToggleMode = mount.mode === "edit" || canEditTarget;
  const menu: RowMenu | undefined = canEditSpace
    ? {
        groups: [
          [
            ...(canToggleMode
              ? [
                  {
                    id: "toggle-mode",
                    label:
                      mount.mode === "read" ? (
                        <Trans>Allow editing</Trans>
                      ) : (
                        <Trans>Make read-only</Trans>
                      ),
                    icon: mount.mode === "read" ? Pencil : Lock,
                  },
                ]
              : []),
            {
              id: "detach",
              label: <Trans>Detach</Trans>,
              icon: Unlink,
              destructive: true,
            },
          ],
        ],
        onSelect(id) {
          if (id === "toggle-mode") {
            const nextMode = mount.mode === "read" ? "edit" : "read";
            void updateMount.mutateAsync({ nodeId: mount.nodeId, mode: nextMode }).catch((error) =>
              notifyFailure({
                key: `mount-update:${mount.nodeId}`,
                title: t`Couldn't update`,
                detail: error,
              }),
            );
          } else if (id === "detach") {
            if (pendingCount > 0) {
              setConfirmDetach(true);
              return;
            }
            void detachMount.mutateAsync(mount.nodeId).catch((error) =>
              notifyFailure({
                key: `mount-detach:${mount.nodeId}`,
                title: t`Couldn't detach`,
                detail: error,
              }),
            );
          }
        },
      }
    : undefined;

  const empty = Boolean(tree && isComplete && tree.children(tree.root.entryId).length === 0);

  return (
    <DropRegion state={drop.dropState} flush>
      <ListRow
        icon={Link2}
        title={mount.targetName}
        meta={
          <span className="inline-flex items-center gap-1.5">
            {pendingCount > 0 ? (
              <Chip kind="count" tone="jade">
                <span aria-hidden>{pendingCount}</span>
                <span className="sr-only">
                  {plural(pendingCount, {
                    one: "# change to review",
                    other: "# changes to review",
                  })}
                </span>
              </Chip>
            ) : null}
            <span>{effectiveEditable ? t`Editable` : t`Read-only`}</span>
          </span>
        }
        onOpen={() => setOpen((was) => !was)}
        controlProps={{ "aria-expanded": open }}
        frameProps={drop.dropProps}
        menu={menu}
        revealActions
      />
      {open ? (
        <div className="pl-2">
          <ChangesSource
            key={draftIds.join()}
            projectId={projectId}
            scope={changes}
            controller={commands}
            listFilter={listFilter}
            treeList={treeList}
            canApply={effectiveEditable && (listScope?.canApply ?? false)}
            canDiscard={listScope?.canDiscard ?? false}
            nested
            isOpen={(file) =>
              file.documentId === activeDocumentId &&
              shownDraft(file.documentId)?.draftId === file.item.draftId
            }
            onPicked={onPicked}
            className="mt-1 mb-1"
          />
          <TreeGroup depth={1}>
            {isError ? (
              <InlineErrorRow message={t`You can't open these files.`} />
            ) : !isComplete || !env || !tree ? (
              <ListLine iconSlot status>
                <Trans>Loading files…</Trans>
              </ListLine>
            ) : empty ? (
              <ListLine iconSlot>
                <Trans>No files yet.</Trans>
              </ListLine>
            ) : (
              <TreeEnvProvider value={env}>
                <TreeChildren parentId={tree.root.entryId} parentPath="" depth={1} />
              </TreeEnvProvider>
            )}
          </TreeGroup>
        </div>
      ) : null}
      <Dialog open={confirmDetach} onOpenChange={setConfirmDetach}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              <Trans>Detach {mount.targetName}?</Trans>
            </DialogTitle>
            <DialogDescription>
              <Plural
                value={pendingCount}
                one="This space has # pending draft change. After detaching, it can't be applied and will remain discardable here."
                other="This space has # pending draft changes. After detaching, they can't be applied and will remain discardable here."
              />
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">
                <Trans>Cancel</Trans>
              </Button>
            </DialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmDetach(false);
                void detachMount.mutateAsync(mount.nodeId).catch((error) =>
                  notifyFailure({
                    key: `mount-detach:${mount.nodeId}`,
                    title: t`Couldn't detach`,
                    detail: error,
                  }),
                );
              }}
            >
              <Trans>Detach</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DropRegion>
  );
}

function DetachedSpaceChangesRow({
  projectId,
  chatThreadId,
  name,
  changes,
  listScope,
  activeDocumentId,
  onPicked,
}: {
  projectId: string;
  chatThreadId: string | null;
  name: string;
  changes: ChangesScope;
  listScope: DraftListScope;
  activeDocumentId: string | null;
  onPicked?: () => void;
}) {
  const pendingCount = listPendingCount(listScope);
  const [open, setOpen] = useState(true);
  const shownDraft = useShownDraft(projectId, chatThreadId);
  const draftIds = useMemo(() => changes.drafts.map((draft) => draft.id), [changes.drafts]);
  const treeList = useMemo(
    () =>
      listScope.targetSpaceId
        ? ({ kind: "project", projectId: listScope.targetSpaceId } as const)
        : null,
    [listScope.targetSpaceId],
  );
  const commands = usePressCommands({
    projectId,
    work: changes.work,
    drafts: draftIds,
    surface: "changes",
    listId: listScope.listId,
    treeList,
    targetSpaceId: listScope.targetSpaceId,
  });
  const listFilter = useMemo(() => ({ listId: listScope.listId }), [listScope.listId]);

  return (
    <div className="mt-1">
      <ListRow
        icon={Unlink}
        title={name}
        meta={
          <span className="inline-flex items-center gap-1.5">
            {pendingCount > 0 ? (
              <Chip kind="count" tone="jade">
                <span aria-hidden>{pendingCount}</span>
                <span className="sr-only">
                  {plural(pendingCount, {
                    one: "# change to review",
                    other: "# changes to review",
                  })}
                </span>
              </Chip>
            ) : null}
            <span>{t`Detached`}</span>
          </span>
        }
        onOpen={() => setOpen((was) => !was)}
        controlProps={{ "aria-expanded": open }}
      />
      {open ? (
        <div className="pl-2">
          <ChangesSource
            key={draftIds.join()}
            projectId={projectId}
            scope={changes}
            controller={commands}
            listFilter={listFilter}
            treeList={treeList}
            canApply={false}
            canDiscard={listScope.canDiscard}
            nested
            isOpen={(file) =>
              file.documentId === activeDocumentId &&
              shownDraft(file.documentId)?.draftId === file.item.draftId
            }
            onPicked={onPicked}
            className="mt-1 mb-1"
          />
        </div>
      ) : null}
    </div>
  );
}
