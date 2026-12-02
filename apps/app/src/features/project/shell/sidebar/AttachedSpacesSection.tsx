import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { Link2, Lock, Pencil, Plus, Unlink } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useDetachSpaceMount,
  useMountedTreeView,
  useSpaceMounts,
  useUpdateSpaceMount,
} from "@/client/query/useSpaceMounts";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ListSectionHeader } from "@/components/ui/list-section";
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
import { SidebarScroll } from "./SourcePane";

const MOUNTED_CAPABILITIES: EntryCapabilities = ["copy"];
const EMPTY_OWNER = { workId: null } as const;

export function AttachedSpacesSection({
  projectId,
  activeDocumentId,
  activeMountAlias,
  onSelectFile,
  onMountedArea,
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
}) {
  const { mounts, isLoading, isError } = useSpaceMounts(projectId);
  const [attachOpen, setAttachOpen] = useState(false);
  const count = mounts.length;
  const mountedDocumentId = activeMountAlias === null ? null : activeDocumentId;
  const [open, setOpen] = useState(count > 0 || activeMountAlias !== null || isError);
  const [previous, setPrevious] = useState({ count, activeMountAlias, mountedDocumentId, isError });
  const navigationChanged =
    previous.activeMountAlias !== activeMountAlias ||
    previous.mountedDocumentId !== mountedDocumentId;
  if (count !== previous.count || navigationChanged || isError !== previous.isError) {
    setPrevious({ count, activeMountAlias, mountedDocumentId, isError });
    if (count > previous.count || (navigationChanged && activeMountAlias !== null) || isError) {
      setOpen(true);
    } else if (previous.count > 0 && count === 0 && activeMountAlias === null) {
      setOpen(false);
    }
  }

  return (
    <>
      <section className="flex max-h-[40%] shrink-0 flex-col border-t border-border-subtle">
        <ListSectionHeader
          label={t`Attached spaces`}
          level={2}
          fold={{ open, onToggle: setOpen }}
          foldedMark={
            count > 0 ? (
              <span className="font-normal text-muted-foreground text-xs tabular-nums">
                {count}
              </span>
            ) : null
          }
          actions={
            <IconButton
              size="sm"
              label={t`Attach space…`}
              tooltipSide="bottom"
              onClick={() => setAttachOpen(true)}
            >
              <Plus aria-hidden />
            </IconButton>
          }
        />
        <SidebarScroll className="px-2" hidden={!open}>
          {isError ? (
            <InlineErrorRow message={t`Couldn't load attached spaces.`} />
          ) : isLoading ? (
            <ListLine iconSlot status>
              <Trans>Loading…</Trans>
            </ListLine>
          ) : (
            mounts.map((mount) => (
              <AttachedSpaceRow
                key={mount.nodeId}
                projectId={projectId}
                mount={mount}
                activeDocumentId={activeMountAlias === mount.alias ? activeDocumentId : null}
                onSelectFile={onSelectFile}
                onMountedArea={onMountedArea}
              />
            ))
          )}
        </SidebarScroll>
      </section>
      <AttachSpaceDialog
        projectId={projectId}
        attached={mounts}
        open={attachOpen}
        onOpenChange={setAttachOpen}
      />
    </>
  );
}

function AttachedSpaceRow({
  projectId,
  mount,
  activeDocumentId,
  onSelectFile,
  onMountedArea,
}: {
  projectId: string;
  mount: SpaceMountSummary;
  activeDocumentId: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
}) {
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
      writable: mount.mode === "edit",
    });
    return () => onMountedArea(mount.nodeId, null);
  }, [mount.nodeId, mount.alias, mount.targetName, mount.mode, tree, onMountedArea]);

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

  const menu: RowMenu = {
    groups: [
      [
        {
          id: "toggle-mode",
          label:
            mount.mode === "read" ? <Trans>Allow editing</Trans> : <Trans>Make read-only</Trans>,
          icon: mount.mode === "read" ? Pencil : Lock,
        },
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
  };

  const empty = Boolean(tree && isComplete && tree.children(tree.root.entryId).length === 0);

  return (
    <DropRegion state={drop.dropState} flush>
      <ListRow
        icon={Link2}
        title={mount.targetName}
        meta={mount.mode === "edit" ? t`Editable` : t`Read-only`}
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
