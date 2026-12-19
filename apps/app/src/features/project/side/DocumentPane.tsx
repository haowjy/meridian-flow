import { type ReactNode, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import type { Lane } from "@/client/project-shell/main-tabs";
import { navigateBrowse, useCurrentBrowseFolder } from "@/client/project-shell/store";
import { cn } from "@/lib/utils";
import { TrashedDocumentHost } from "../context/DocumentHost";
import { type NewDocumentSideMeta, useNewDocument } from "../context/use-new-document";
import type { ChatNavigation } from "../routing/chat-navigation";
import { SideHistoryButtons } from "../shell/TabHistoryButtons";
import { pageSheetClass } from "../shell/tab-chip";
import { DocumentChoices } from "./DocumentChoices";
import { SideEmptyHeader, SideTrashedDocumentHeader } from "./SideHeader";
import type { SideFailure } from "./side-item";

export function DocumentPaneBrowse({
  projectId,
  active,
  pending,
  failed,
  canCreate = true,
  onOpenDocument,
  title,
  actions,
  onOpenInMain,
  reservePanelToggle,
  notice,
}: {
  projectId: string;
  active: boolean;
  pending: boolean;
  failed: SideFailure | null;
  canCreate?: boolean;
  onOpenDocument: (documentId: string, meta?: NewDocumentSideMeta) => void;
  title?: ReactNode;
  actions?: ReactNode;
  onOpenInMain?: () => void;
  reservePanelToggle?: boolean;
  notice?: ReactNode;
}) {
  const accountId = useAccountId();
  const folderId = useCurrentBrowseFolder(accountId, projectId);
  const sideOpener = useMemo(
    () => (canCreate ? { kind: "side" as const, openInSide: onOpenDocument } : null),
    [canCreate, onOpenDocument],
  );
  const onNewDocument = useNewDocument(projectId, sideOpener);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SideEmptyHeader
        projectId={projectId}
        pending={pending}
        title={title}
        actions={actions}
        onOpenInMain={onOpenInMain}
        reservePanelToggle={reservePanelToggle}
      />
      <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col")}>
        {pending || failed ? null : (
          <DocumentChoices
            projectId={projectId}
            current={null}
            folderId={folderId}
            onNavigateFolder={(next) => navigateBrowse(accountId, projectId, next)}
            toolbarLeading={<SideHistoryButtons projectId={projectId} active={active} />}
            choose={onOpenDocument}
            onNewDocument={onNewDocument}
            notice={notice}
          />
        )}
      </div>
    </div>
  );
}

export function DocumentPaneTrashed({
  projectId,
  documentId,
  active,
  failed,
  onOpenDocument,
  openTabs,
  openChat = null,
  actions,
  onOpenInMain,
  reservePanelToggle,
}: {
  projectId: string;
  documentId: string;
  active: boolean;
  failed: SideFailure | null;
  onOpenDocument: (documentId: string, meta?: NewDocumentSideMeta) => void;
  openTabs?: Lane<"document">["tabs"];
  openChat?: ChatNavigation["openChat"] | null;
  actions?: ReactNode;
  onOpenInMain?: () => void;
  reservePanelToggle?: boolean;
}) {
  return (
    <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
      <SideTrashedDocumentHeader
        projectId={projectId}
        documentId={documentId}
        failed={failed}
        onOpenDocument={onOpenDocument}
        openTabs={openTabs}
        actions={actions}
        onOpenInMain={onOpenInMain}
        reservePanelToggle={reservePanelToggle}
      />
      <div className={cn(pageSheetClass(true), "relative flex min-h-0 flex-1 flex-col")}>
        <TrashedDocumentHost
          openChat={openChat}
          key={documentId}
          projectId={projectId}
          documentId={documentId}
          place="side"
          toolbarLeading={<SideHistoryButtons projectId={projectId} active={active} />}
        />
      </div>
    </div>
  );
}
