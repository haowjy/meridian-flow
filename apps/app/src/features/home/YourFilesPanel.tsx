import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Trash2, X } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { navigateBrowse, useCurrentBrowseFolder } from "@/client/project-shell/store";
import { useProjectWake } from "@/client/query/useProjectWake";
import { IconButton } from "@/components/ui/icon-button";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { DraftNoticeLine, useDocumentNotice } from "@/features/draft-review/CommandNotice";
import { DocumentHost, TrashedDocumentHost } from "@/features/project/context/DocumentHost";
import { DocumentTrashRestoreProvider } from "@/features/project/context/DocumentTrashRestoreProvider";
import { ProjectDocumentNavigationProvider } from "@/features/project/context/open-project-document";
import {
  type NewDocumentSideMeta,
  useNewDocument,
} from "@/features/project/context/use-new-document";
import { TrashSource } from "@/features/project/shell/sidebar/TrashSource";
import { useSidebarUndo } from "@/features/project/shell/sidebar/use-sidebar-undo";
import { SideHistoryButtons } from "@/features/project/shell/TabHistoryButtons";
import { pageSheetClass } from "@/features/project/shell/tab-chip";
import { DocumentChoices } from "@/features/project/side/DocumentChoices";
import {
  SideDocumentHeader,
  SideEmptyHeader,
  SideTrashedDocumentHeader,
} from "@/features/project/side/SideHeader";
import { SideViewProvider, usePlace, useSideItem } from "@/features/project/side/SideView";
import type { MainForSide } from "@/features/project/side/side-item";
import { cn } from "@/lib/utils";

const SIDE_ONLY_MAIN: MainForSide = { kind: "chat-home" };

export function YourFilesPanel({
  personalSpaceId,
  onClose,
}: {
  personalSpaceId: string;
  onClose: () => void;
}) {
  const accountId = useAccountId();
  useProjectWake(personalSpaceId);
  const showBrowse = useCallback(
    () => navigateBrowse(accountId, personalSpaceId, null),
    [accountId, personalSpaceId],
  );
  return (
    <section
      aria-label={t`Your files`}
      className="flex h-full min-h-0 flex-col bg-chrome text-foreground"
    >
      <DocumentTrashRestoreProvider key={personalSpaceId} projectId={personalSpaceId}>
        <ProjectDocumentNavigationProvider route={null} projectId={personalSpaceId}>
          <SideViewProvider
            projectId={personalSpaceId}
            main={SIDE_ONLY_MAIN}
            phone={false}
            onShowEditorRecents={showBrowse}
          >
            <YourFilesPane projectId={personalSpaceId} onClose={onClose} />
          </SideViewProvider>
        </ProjectDocumentNavigationProvider>
      </DocumentTrashRestoreProvider>
    </section>
  );
}

function YourFilesPane({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const accountId = useAccountId();
  const side = useSideItem();
  const folderId = useCurrentBrowseFolder(accountId, projectId);
  const place = usePlace();
  const [trashOpen, setTrashOpen] = useState(false);
  const discarded = useDocumentNotice(projectId, null);
  const undo = useSidebarUndo(projectId, LIVE_VERSION);
  const openInSide = useCallback(
    (documentId: string, meta?: NewDocumentSideMeta) => {
      setTrashOpen(false);
      place({ kind: "document", documentId, ...meta });
    },
    [place],
  );
  const sideOpener = useMemo(() => ({ kind: "side" as const, openInSide }), [openInSide]);
  const onNewDocument = useNewDocument(projectId, sideOpener);
  const trashTarget = useMemo(
    () => ({
      shown: side.item?.kind === "document" && side.trashed ? side.item.documentId : null,
      open: (documentId: string) => {
        setTrashOpen(false);
        place({ kind: "document", documentId });
      },
    }),
    [side.item, side.trashed, place],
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

  const sideTab = side.item?.kind === "document" ? side.document : null;
  const sideTrashedId =
    side.item?.kind === "document" && side.trashed ? side.item.documentId : null;

  if (trashOpen) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: catches Cmd/Ctrl+Z bubbling from focusable rows inside the panel.
      <div
        className="flex min-h-0 flex-1 flex-col"
        onKeyDown={(event) => {
          if (undo.handles(event)) undo.press("project");
        }}
      >
        <SideEmptyHeader
          projectId={projectId}
          browseActive={false}
          onBrowse={() => {
            setTrashOpen(false);
            navigateBrowse(accountId, projectId, null);
          }}
          title={
            <span className="truncate px-2 text-xs font-medium text-foreground">
              <Trans>Your files</Trans>
            </span>
          }
          actions={panelActions}
          reservePanelToggle={false}
        />
        <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col pt-1")}>
          <TrashSource projectId={projectId} trash={trashTarget} />
        </div>
      </div>
    );
  }

  if (sideTab) {
    return (
      <DocumentHost
        key={`document:${sideTab.documentId}`}
        projectId={projectId}
        document={sideTab}
        place="side"
        visible
        presentation="desktop"
        editorWorkId={null}
        header={
          <SideDocumentHeader
            projectId={projectId}
            document={sideTab}
            actions={panelActions}
            reservePanelToggle={false}
          />
        }
      />
    );
  }

  if (sideTrashedId) {
    return (
      <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
        <SideTrashedDocumentHeader
          projectId={projectId}
          documentId={sideTrashedId}
          actions={panelActions}
          reservePanelToggle={false}
        />
        <div className={cn(pageSheetClass(true), "relative flex min-h-0 flex-1 flex-col")}>
          <TrashedDocumentHost
            openChat={null}
            key={sideTrashedId}
            projectId={projectId}
            documentId={sideTrashedId}
            place="side"
            toolbarLeading={<SideHistoryButtons projectId={projectId} active />}
          />
        </div>
      </div>
    );
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: catches Cmd/Ctrl+Z bubbling from focusable rows inside the panel.
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (undo.handles(event)) undo.press("project");
      }}
    >
      <SideEmptyHeader
        projectId={projectId}
        title={
          <span className="truncate px-2 text-xs font-medium text-foreground">
            <Trans>Your files</Trans>
          </span>
        }
        actions={panelActions}
        reservePanelToggle={false}
      />
      <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col")}>
        {side.pending || side.failed ? null : (
          <DocumentChoices
            projectId={projectId}
            current={null}
            folderId={folderId}
            onNavigateFolder={(next) => navigateBrowse(accountId, projectId, next)}
            toolbarLeading={<SideHistoryButtons projectId={projectId} active />}
            choose={openInSide}
            onNewDocument={onNewDocument}
            notice={discarded ? <DraftNoticeLine notice={discarded} className="px-0" /> : null}
          />
        )}
      </div>
    </div>
  );
}
