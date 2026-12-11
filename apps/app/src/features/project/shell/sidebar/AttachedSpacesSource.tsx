import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftListScope } from "@meridian/contracts/drafts";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { Link2, Lock, Pencil, Plus, Unlink } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useDetachSpaceMount,
  useSpaceMounts,
  useUpdateSpaceMount,
} from "@/client/query/useSpaceMounts";
import { useMountEditable, useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import type { RowMenu } from "@/components/ui/row-menu";
import { type TreeFile, withoutHiddenEntries } from "@/core/project-tree/tree-view";
import { PlainContextTree, PlainTreeRoot, type TreeEnv } from "../../context/ContextTreeRows";
import { parentContextEntryPath } from "../../context/context-entry-name";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { DropRegion } from "../../context/tree-drop/DropRegion";
import { type TreeDropTarget, useTreeDropTarget } from "../../context/tree-drop/tree-drop";
import { treeFolderIds } from "../../context/tree-expansion-state";
import type { EntryCapabilities } from "../../context/use-entry-interaction";
import { useTreeExpansion } from "../../context/use-tree-expansion";
import { useTreeFeedback } from "../../context/use-tree-feedback";
import { AttachSpaceDialog } from "./AttachSpaceDialog";
import { type ChangesScope, listPendingCount } from "./ChangesSource";
import { MountedSpaceChanges, useMountedSpaceTree } from "./mounted-space-tree";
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

  const mounted = useMountedSpaceTree({
    projectId,
    areaKey: mount.nodeId,
    mount,
    editable: effectiveEditable,
    changes,
    listScope,
    onMountedArea,
  });
  const { tree: full, isComplete, isError } = mounted.treeState;
  const tree = useMemo(() => (full ? withoutHiddenEntries(full) : null), [full]);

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
    setOpen(true);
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
  const hasChangesBlock = listScope !== null || changes.drafts.length > 0;

  return (
    <DropRegion state={drop.dropState}>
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
          {hasChangesBlock ? (
            <div className="pl-2">
              <MountedSpaceChanges
                projectId={projectId}
                changes={changes}
                listScope={listScope}
                mounted={mounted}
                canApply={effectiveEditable}
                activeDocumentId={activeDocumentId}
                onPicked={onPicked}
                nested
                className="mt-1 mb-1"
              />
            </div>
          ) : null}
          {isError ? (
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
