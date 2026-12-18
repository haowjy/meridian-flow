import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { X } from "lucide-react";
import { useCallback, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { navigateBrowse, useCurrentBrowseFolder } from "@/client/project-shell/store";
import { useProjectWake } from "@/client/query/useProjectWake";
import { IconButton } from "@/components/ui/icon-button";
import { DocumentHost, TrashedDocumentHost } from "@/features/project/context/DocumentHost";
import { DocumentTrashRestoreProvider } from "@/features/project/context/DocumentTrashRestoreProvider";
import { ProjectDocumentNavigationProvider } from "@/features/project/context/open-project-document";
import {
  type NewDocumentSideMeta,
  useNewDocument,
} from "@/features/project/context/use-new-document";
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
        <ProjectDocumentNavigationProvider key={personalSpaceId} projectId={personalSpaceId}>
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
  const openInSide = useCallback(
    (documentId: string, meta?: NewDocumentSideMeta) => {
      place({ kind: "document", documentId, ...meta });
    },
    [place],
  );
  const sideOpener = useMemo(() => ({ kind: "side" as const, openInSide }), [openInSide]);
  const onNewDocument = useNewDocument(projectId, sideOpener);
  const closeAction = (
    <IconButton size="sm" label={t`Close Your files`} onClick={onClose}>
      <X aria-hidden />
    </IconButton>
  );

  const sideTab = side.item?.kind === "document" ? side.document : null;
  const sideTrashedId =
    side.item?.kind === "document" && side.trashed ? side.item.documentId : null;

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
            actions={closeAction}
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
          actions={closeAction}
          reservePanelToggle={false}
        />
        <div className={cn(pageSheetClass(true), "relative flex min-h-0 flex-1 flex-col")}>
          <TrashedDocumentHost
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
    <div className="flex min-h-0 flex-1 flex-col">
      <SideEmptyHeader
        projectId={projectId}
        title={
          <span className="truncate px-2 text-xs font-medium text-foreground">
            <Trans>Your files</Trans>
          </span>
        }
        actions={closeAction}
        reservePanelToggle={false}
      />
      <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col")}>
        {side.pending || side.failed ? null : (
          <DocumentChoices
            projectId={projectId}
            current={null}
            showOpenTabs={false}
            folderId={folderId}
            onNavigateFolder={(next) => navigateBrowse(accountId, projectId, next)}
            toolbarLeading={<SideHistoryButtons projectId={projectId} active />}
            choose={openInSide}
            onNewDocument={onNewDocument}
          />
        )}
      </div>
    </div>
  );
}
