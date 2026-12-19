import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Trash2, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useProjectWake } from "@/client/query/useProjectWake";
import { useMountsInStandings } from "@/client/query/useSpaceMounts";
import { IconButton } from "@/components/ui/icon-button";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { DraftNoticeLine, useDocumentNotice } from "@/features/draft-review/CommandNotice";
import { DocumentHost } from "@/features/project/context/DocumentHost";
import { DocumentTrashRestoreProvider } from "@/features/project/context/DocumentTrashRestoreProvider";
import {
  type DocumentPlacementPort,
  ProjectDocumentNavigationProvider,
  useRegisterDocumentPlacement,
} from "@/features/project/context/open-project-document";
import type { NewDocumentSideMeta } from "@/features/project/context/use-new-document";
import { TrashSource } from "@/features/project/shell/sidebar/TrashSource";
import { useSidebarUndo } from "@/features/project/shell/sidebar/use-sidebar-undo";
import { pageSheetClass } from "@/features/project/shell/tab-chip";
import { DocumentPaneBrowse, DocumentPaneTrashed } from "@/features/project/side/DocumentPane";
import { OpenProjectFolderProvider, useDocumentSlot } from "@/features/project/side/document-slot";
import { SideDocumentHeader, SideEmptyHeader } from "@/features/project/side/SideHeader";
import { cn } from "@/lib/utils";

export function YourFilesPanel({
  personalSpaceId,
  onClose,
}: {
  personalSpaceId: string;
  onClose: () => void;
}) {
  useProjectWake(personalSpaceId);
  useMountsInStandings(personalSpaceId);
  return (
    <section
      aria-label={t`Your files`}
      className="flex h-full min-h-0 flex-col bg-chrome text-foreground"
    >
      <DocumentTrashRestoreProvider key={personalSpaceId} projectId={personalSpaceId}>
        <ProjectDocumentNavigationProvider route={null} projectId={personalSpaceId}>
          <YourFilesPane projectId={personalSpaceId} onClose={onClose} />
        </ProjectDocumentNavigationProvider>
      </DocumentTrashRestoreProvider>
    </section>
  );
}

function YourFilesPane({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const slot = useDocumentSlot(projectId);
  const [trashOpen, setTrashOpen] = useState(false);
  const discarded = useDocumentNotice(projectId, null);
  const undo = useSidebarUndo(projectId, LIVE_VERSION);

  const openDocument = useCallback(
    (documentId: string, meta?: NewDocumentSideMeta) => {
      setTrashOpen(false);
      slot.openDocument({ documentId, ...meta });
    },
    [slot.openDocument],
  );
  const placeDocument = useCallback<DocumentPlacementPort>(
    (item, draft) => {
      setTrashOpen(false);
      slot.openDocument(item, draft);
      return "side";
    },
    [slot.openDocument],
  );
  useRegisterDocumentPlacement(placeDocument);

  const openFolder = useCallback(
    (folderId: string) => {
      setTrashOpen(false);
      slot.browseFolder(folderId);
    },
    [slot.browseFolder],
  );

  const trashTarget = useMemo(
    () => ({
      shown: slot.trashedId,
      open: (documentId: string) => openDocument(documentId),
    }),
    [slot.trashedId, openDocument],
  );

  const panelTitle = (
    <span className="truncate px-2 text-xs font-medium text-foreground">
      <Trans>Your files</Trans>
    </span>
  );
  const panelActions = (
    <>
      <IconButton
        size="sm"
        label={t`Trash`}
        aria-pressed={trashOpen}
        onClick={() => setTrashOpen((open) => !open)}
      >
        <Trash2 aria-hidden />
      </IconButton>
      <IconButton size="sm" label={t`Close Your files`} onClick={onClose}>
        <X aria-hidden />
      </IconButton>
    </>
  );

  let body: React.ReactNode;
  if (trashOpen) {
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <SideEmptyHeader
          projectId={projectId}
          browseActive={false}
          onBrowse={() => {
            setTrashOpen(false);
            slot.browseFolder(null);
          }}
          title={panelTitle}
          actions={panelActions}
          reservePanelToggle={false}
        />
        <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col pt-1")}>
          <TrashSource projectId={projectId} trash={trashTarget} />
        </div>
      </div>
    );
  } else if (slot.document) {
    body = (
      <DocumentHost
        key={`document:${slot.document.documentId}`}
        projectId={projectId}
        document={slot.document}
        place="side"
        visible
        presentation="desktop"
        editorWorkId={null}
        header={
          <SideDocumentHeader
            projectId={projectId}
            document={slot.document}
            failed={slot.failed}
            onOpenDocument={openDocument}
            actions={panelActions}
            reservePanelToggle={false}
          />
        }
      />
    );
  } else if (slot.trashedId) {
    body = (
      <DocumentPaneTrashed
        projectId={projectId}
        documentId={slot.trashedId}
        active
        failed={slot.failed}
        onOpenDocument={openDocument}
        actions={panelActions}
        reservePanelToggle={false}
      />
    );
  } else {
    body = (
      <DocumentPaneBrowse
        projectId={projectId}
        active
        pending={slot.pending}
        failed={slot.failed}
        onOpenDocument={openDocument}
        title={panelTitle}
        actions={panelActions}
        reservePanelToggle={false}
        notice={discarded ? <DraftNoticeLine notice={discarded} className="px-0" /> : null}
      />
    );
  }

  return (
    <OpenProjectFolderProvider value={openFolder}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: catches Cmd/Ctrl+Z bubbling from focusable rows inside the panel. */}
      <div
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={(event) => {
          if (undo.handles(event)) undo.press("project");
        }}
      >
        {body}
      </div>
    </OpenProjectFolderProvider>
  );
}
