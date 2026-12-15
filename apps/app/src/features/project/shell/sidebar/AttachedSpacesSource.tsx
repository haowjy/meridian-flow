import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftListScope } from "@meridian/contracts/drafts";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { Link2, Lock, Pencil, Plus, Unlink } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { type SourceView, useSourceView, writeSourceView } from "@/client/project-shell/store";
import {
  useDetachSpaceMount,
  useSpaceMounts,
  useUpdateSpaceMount,
} from "@/client/query/useSpaceMounts";
import { useMountEditable, useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import type { RowMenu } from "@/components/ui/row-menu";
import { type TreeFile, withoutHiddenEntries } from "@/core/project-tree/tree-view";
import { PlainContextTree, PlainTreeRoot, type TreeEnv } from "../../context/ContextTreeRows";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { DropRegion } from "../../context/tree-drop/DropRegion";
import { type TreeDropTarget, useTreeDropTarget } from "../../context/tree-drop/tree-drop";
import { treeFolderIds } from "../../context/tree-expansion-state";
import { useTreeReveal } from "../../context/tree-reveal";
import type { EntryCapabilities } from "../../context/use-entry-interaction";
import { useTreeExpansion } from "../../context/use-tree-expansion";
import { useTreeFeedback } from "../../context/use-tree-feedback";
import { changedWithAncestors, shellChangeTooltip, useShellTreeVersion } from "../../tree-version";
import { AttachSpaceDialog } from "./AttachSpaceDialog";
import { type ChangesScope, listPendingCount, SourceViewToggle } from "./ChangesSource";
import { useMountedSpaceChanges, useMountedSpaceTree } from "./mounted-space-tree";
import { type SourceDrop, SourcePane } from "./SourcePane";

const MOUNTED_CAPABILITIES: EntryCapabilities = ["copy"];
const EMPTY_OWNER = { workId: null } as const;

export function AttachedSpacesSource({
  projectId,
  activeDocumentId,
  activeMountAlias,
  changes,
  onSelectFile,
  onPicked,
  onMountedArea,
  drop,
}: {
  projectId: string;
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
  const updateMount = useUpdateSpaceMount(projectId);
  const detachMount = useDetachSpaceMount(projectId);
  const [attachOpen, setAttachOpen] = useState(false);
  const openAttach = () => setAttachOpen(true);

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
          ) : mounts.length === 0 ? (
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
            <PlainTreeRoot label={t`Attached spaces`}>
              {mounts.map((mount, index) => (
                <AttachedSpaceMount
                  key={mount.nodeId}
                  projectId={projectId}
                  mount={mount}
                  posInSet={index + 1}
                  setSize={mounts.length}
                  changes={changes}
                  listScope={attachedByTarget.get(mount.targetSpaceId) ?? null}
                  activeDocumentId={activeMountAlias === mount.alias ? activeDocumentId : null}
                  onSelectFile={onSelectFile}
                  onPicked={onPicked}
                  onMountedArea={onMountedArea}
                  updateMount={updateMount}
                  detachMount={detachMount}
                />
              ))}
            </PlainTreeRoot>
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

function AttachedSpaceMount({
  projectId,
  mount,
  posInSet,
  setSize,
  changes,
  listScope,
  activeDocumentId,
  onSelectFile,
  onPicked,
  onMountedArea,
  updateMount,
  detachMount,
}: {
  projectId: string;
  mount: SpaceMountSummary;
  posInSet: number;
  setSize: number;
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
  updateMount: ReturnType<typeof useUpdateSpaceMount>;
  detachMount: ReturnType<typeof useDetachSpaceMount>;
}) {
  const {
    editable: effectiveEditable,
    canEditSpace,
    canEditTarget,
  } = useMountEditable(projectId, mount);
  const pendingCount = listScope ? listPendingCount(listScope) : 0;
  const [open, setOpen] = useState(pendingCount > 0);
  const toggleOpen = useCallback(() => setOpen((was) => !was), []);
  const revealOpen = useCallback(() => setOpen(true), []);

  const accountId = useAccountId();
  const sourceKey = `mount:${mount.nodeId}`;
  const storedView = useSourceView(accountId, projectId, sourceKey);
  const view: SourceView = changes.work ? storedView : "files";
  const setView = useCallback(
    (next: SourceView) => {
      writeSourceView(accountId, projectId, sourceKey, next);
      setOpen(true);
    },
    [accountId, projectId, sourceKey],
  );
  const shell = useShellTreeVersion();
  const mounted = useMountedSpaceTree({
    projectId,
    areaKey: mount.nodeId,
    mount,
    editable: effectiveEditable,
    changes,
    listScope,
    onMountedArea,
  });
  const mountedChanges = useMountedSpaceChanges({
    projectId,
    changes,
    listScope,
    mounted,
    canApply: effectiveEditable,
    activeDocumentId,
    onPicked,
    nested: true,
    enabled: Boolean(changes.work) && open && view === "changes",
  });
  const { tree: full, isComplete, isError } = mounted.treeState;
  const tree = useMemo(() => (full ? withoutHiddenEntries(full) : null), [full]);
  const changed = useMemo(
    () => (shell?.work ? changedWithAncestors(tree, shell.changed) : null),
    [shell?.work, shell?.changed, tree],
  );
  const changeTooltip = useMemo(
    () => (shell?.work ? (id: string) => shellChangeTooltip(shell, id) : undefined),
    [shell],
  );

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

  useTreeReveal({
    tree,
    activeDocumentId,
    setExpandedEntryIds,
    onActiveRevealed: revealOpen,
    onFolderRevealed: revealOpen,
  });

  const notices = useTreeFeedback(tree);
  const env = useMemo<TreeEnv | null>(
    () =>
      tree
        ? {
            projectId,
            owner: EMPTY_OWNER,
            scheme: "space",
            capabilities: MOUNTED_CAPABILITIES,
            activeDocumentId,
            changed,
            changeTooltip,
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
    [
      projectId,
      tree,
      activeDocumentId,
      changed,
      changeTooltip,
      onSelectFile,
      notices,
      isExpanded,
      toggleEntry,
    ],
  );

  const dropTarget = useMemo<TreeDropTarget>(
    () => ({
      scheme: "space",
      treeRootId: tree?.root.entryId ?? `mount:${mount.nodeId}`,
      folder: null,
    }),
    [tree?.root.entryId, mount.nodeId],
  );
  const drop = useTreeDropTarget(dropTarget, { reveal: revealOpen });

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
    <DropRegion state={drop.dropState}>
      <ListRow
        icon={Link2}
        title={mount.targetName}
        tone={changed && changed.size > 0 ? "jade" : undefined}
        meta={changes.work ? undefined : effectiveEditable ? t`Editable` : t`Read-only`}
        accessory={
          changes.work ? (
            <span className="mr-0.5 flex shrink-0 items-center">
              <SourceViewToggle
                filesLabel={t`Files`}
                view={view}
                onChange={setView}
                count={pendingCount}
                compact
              />
            </span>
          ) : null
        }
        onOpen={toggleOpen}
        controlProps={{
          role: "treeitem",
          "aria-level": 1,
          "aria-posinset": posInSet,
          "aria-setsize": setSize,
          "aria-expanded": open,
        }}
        frameProps={drop.dropProps}
        menu={menu}
        revealActions
      />
      {open ? (
        // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA group inside role="tree", not a form fieldset.
        <div role="group">
          {view === "changes" ? (
            <div className="pl-2">{mountedChanges.body}</div>
          ) : isError ? (
            <div className="pl-2">
              <InlineErrorRow message={t`You can't open these files.`} />
            </div>
          ) : !isComplete || !env || !tree ? (
            <div className="pl-2">
              <ListLine iconSlot status>
                <Trans>Loading files…</Trans>
              </ListLine>
            </div>
          ) : empty ? (
            <div className="pl-2">
              <ListLine iconSlot>
                <Trans>No files yet.</Trans>
              </ListLine>
            </div>
          ) : (
            <PlainContextTree
              env={env}
              rootId={tree.root.entryId}
              rootPath=""
              baseDepth={1}
              ariaLevelBase={2}
            />
          )}
        </div>
      ) : null}
    </DropRegion>
  );
}
