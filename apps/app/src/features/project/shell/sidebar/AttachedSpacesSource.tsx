import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { Link2, Lock, Pencil, Plus, Unlink } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useProjectListStatus } from "@/client/query/useProjectList";
import {
  useDetachSpaceMount,
  useMountedTreeView,
  useSpaceMounts,
  useUpdateSpaceMount,
} from "@/client/query/useSpaceMounts";
import { canEditSpaceRole, useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import type { RowMenu } from "@/components/ui/row-menu";
import type { TreeFile } from "@/core/project-tree/tree-view";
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
import { AttachSpaceDialog } from "./AttachSpaceDialog";
import { type SourceDrop, SourcePane } from "./SourcePane";

const MOUNTED_CAPABILITIES: EntryCapabilities = ["copy"];
const EMPTY_OWNER = { workId: null } as const;

export function AttachedSpacesSource({
  projectId,
  activeDocumentId,
  activeMountAlias,
  onSelectFile,
  onMountedArea,
  drop,
}: {
  projectId: string;
  activeDocumentId: string | null;
  activeMountAlias: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
  drop: SourceDrop;
}) {
  const { mounts, isLoading, isError } = useSpaceMounts(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const { projects } = useProjectListStatus();
  const [attachOpen, setAttachOpen] = useState(false);
  const openAttach = () => setAttachOpen(true);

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
            mounts.map((mount) => {
              const targetRole =
                projects?.find((entry) => entry.id === mount.targetSpaceId)?.role ?? null;
              return (
                <AttachedSpaceRow
                  key={mount.nodeId}
                  projectId={projectId}
                  mount={mount}
                  canEditSpace={canEditSpace}
                  canEditTarget={canEditSpaceRole(targetRole)}
                  activeDocumentId={activeMountAlias === mount.alias ? activeDocumentId : null}
                  onSelectFile={onSelectFile}
                  onMountedArea={onMountedArea}
                />
              );
            })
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
  mount,
  canEditSpace,
  canEditTarget,
  activeDocumentId,
  onSelectFile,
  onMountedArea,
}: {
  projectId: string;
  mount: SpaceMountSummary;
  canEditSpace: boolean;
  canEditTarget: boolean;
  activeDocumentId: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
}) {
  const effectiveEditable = canEditSpace && mount.mode === "edit" && canEditTarget;
  const [open, setOpen] = useState(activeDocumentId !== null);
  const treeState = useMountedTreeView(mount);
  const { tree, isComplete, isError } = treeState;
  const updateMount = useUpdateSpaceMount(projectId);
  const detachMount = useDetachSpaceMount(projectId);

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
    });
    return () => onMountedArea(mount.nodeId, null);
  }, [mount.nodeId, mount.alias, mount.targetName, effectiveEditable, tree, onMountedArea]);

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
        meta={effectiveEditable ? t`Editable` : t`Read-only`}
        onOpen={() => setOpen((was) => !was)}
        controlProps={{ "aria-expanded": open }}
        frameProps={drop.dropProps}
        menu={menu}
        revealActions
      />
      {open ? (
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
      ) : null}
    </DropRegion>
  );
}
