import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { IDockviewPanelProps, IWatermarkPanelProps } from "dockview-react";
import { FileText, Loader2, MessageSquare } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { placeTab } from "@/client/project-shell/open-document-from-file";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import type { OpenDocument } from "@/client/stores";
import { Button } from "@/components/ui/button";
import { WorkDraftCommandsBoundary } from "@/features/draft-review/usePressCommands";
import { ChatSurface } from "../chat/ChatSurface";
import { RecentChatsLanding } from "../chat/RecentChatsLanding";
import { DocumentHost, MainDocumentStatus } from "../context/DocumentHost";
import { useDescribeProjectDocument } from "../context/open-project-document";
import { TrashedDocument } from "../context/TrashedDocument";
import { RecentDocumentsLanding } from "../RecentDocumentsLanding";
import { ProjectRouteBoundary } from "../routing/ProjectRouteBoundary";
import { DocumentChoices } from "../side/DocumentChoices";
import { useSideChatName } from "../side/SideHeader";
import {
  type ChapterPanelParams,
  type ChatPanelParams,
  type NotePanelParams,
  PanelPortalBoundary,
  type PickerPanelParams,
  useDockviewShell,
} from "./dockview-bridge";

function useResolvedDocument(
  projectId: string,
  documentId: string | null,
  editorWorkId: string | null,
): { document: OpenDocument | null; failed: boolean } {
  const trees = useProjectTrees(projectId);
  const describeDocument = useDescribeProjectDocument(projectId);

  const syncDocument = useMemo<OpenDocument | null>(() => {
    if (!documentId) return null;
    const found = trees.find(documentId);
    if (!found) return null;
    const placed = placeTab(
      { scheme: found.source.scheme, file: found.file, owner: ownerOfSource(found.source) },
      trees.isComplete,
    );
    return placed.kind === "projected" ? placed.document : null;
  }, [documentId, trees]);

  const [described, setDescribed] = useState<{
    documentId: string;
    document: OpenDocument | null;
    done: boolean;
  } | null>(null);

  useEffect(() => {
    if (!documentId || syncDocument) {
      setDescribed(null);
      return;
    }
    let cancelled = false;
    void describeDocument(documentId, editorWorkId ?? undefined).then(
      (doc) => {
        if (!cancelled) setDescribed({ documentId, document: doc, done: true });
      },
      () => {
        if (!cancelled) setDescribed({ documentId, document: null, done: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [documentId, describeDocument, editorWorkId, syncDocument]);

  const document =
    syncDocument ?? (described?.documentId === documentId ? described.document : null);
  const failed =
    !syncDocument && Boolean(described?.documentId === documentId && described.done && !document);
  return { document, failed };
}

export function ChapterPanel({ api, params }: IDockviewPanelProps<ChapterPanelParams>) {
  const standaloneDocId = params?.kind === "document" ? params.documentId : undefined;

  return (
    <PanelPortalBoundary api={api}>
      {!standaloneDocId ? (
        <MainChapterPanelBody api={api} />
      ) : (
        <StandaloneDocumentPanelBody
          api={api}
          documentId={standaloneDocId}
          fallbackTitle={params?.title}
          popout={false}
        />
      )}
    </PanelPortalBoundary>
  );
}

function MainChapterPanelBody({ api }: { api: IDockviewPanelProps["api"] }) {
  const {
    projectId,
    editorWorkId,
    props,
    main,
    mainTab,
    chatRecents,
    mask,
    trashedId,
    onNewDocument,
  } = useDockviewShell();

  const title = mainTab
    ? mainTab.name
    : chatRecents
      ? t`Chats`
      : trashedId
        ? t`Trash`
        : t`Documents`;

  useEffect(() => {
    api.setTitle(title);
  }, [api, title]);

  if (mainTab) {
    return (
      <DocumentHost
        key={mainTab.documentId}
        projectId={projectId}
        document={mainTab}
        place="main"
        visible
        main={main.document}
        presentation="desktop"
        editorWorkId={editorWorkId}
      />
    );
  }

  if (chatRecents) {
    return <RecentChatsLanding projectId={projectId} />;
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col bg-card">
      <ProjectRouteBoundary {...mask}>
        {!props.contextLive ? null : trashedId ? (
          <TrashedDocument key={trashedId} projectId={projectId} documentId={trashedId} />
        ) : main.document.requested ? (
          <MainDocumentStatus main={main.document} />
        ) : (
          <RecentDocumentsLanding
            projectId={projectId}
            editorWorkId={editorWorkId}
            onNewDocument={onNewDocument}
          />
        )}
      </ProjectRouteBoundary>
    </div>
  );
}

function StandaloneDocumentPanelBody({
  api,
  documentId,
  fallbackTitle,
  popout,
}: {
  api: IDockviewPanelProps["api"];
  documentId: string;
  fallbackTitle?: string;
  popout: boolean;
}) {
  const { projectId, editorWorkId } = useDockviewShell();
  const { document, failed } = useResolvedDocument(projectId, documentId, editorWorkId);
  const title = document?.name ?? fallbackTitle ?? (popout ? t`Note` : t`Document`);

  useEffect(() => {
    api.setTitle(title);
  }, [api, title]);

  if (document) {
    return (
      <DocumentHost
        key={document.documentId}
        projectId={projectId}
        document={document}
        place="side"
        popout={popout}
        visible
        presentation="desktop"
        editorWorkId={editorWorkId}
      />
    );
  }

  if (failed) {
    return (
      <div className="grid h-full place-items-center px-4 text-center text-xs text-muted-foreground">
        {popout ? t`Couldn't open this note.` : t`Couldn't open this document.`}
      </div>
    );
  }

  return (
    <div className="grid h-full place-items-center text-muted-foreground">
      <Loader2 className="size-4 animate-spin" aria-hidden />
    </div>
  );
}

export function NotePanel({ api, params }: IDockviewPanelProps<NotePanelParams>) {
  return (
    <PanelPortalBoundary api={api}>
      <StandaloneDocumentPanelBody
        api={api}
        documentId={params.documentId}
        fallbackTitle={params.title}
        popout
      />
    </PanelPortalBoundary>
  );
}

export function ChatPanel({ api }: IDockviewPanelProps<ChatPanelParams>) {
  const { projectId, props, chatThread } = useDockviewShell();
  const chatName = useSideChatName(projectId, chatThread);

  useEffect(() => {
    api.setTitle(chatName);
  }, [api, chatName]);

  return (
    <PanelPortalBoundary api={api}>
      <ProjectRouteBoundary destinationKey={props.routeLocationKey}>
        <WorkDraftCommandsBoundary value={props.chatCommands}>
          <ChatSurface
            projectId={projectId}
            threadId={chatThread}
            activeWork={props.chatWork}
            availableWorks={props.availableWorks}
            place="side"
            presentation="desktop"
            visible
            onOpenContextTarget={(target) => void props.onOpenContextTarget(target)}
            header={null}
          />
        </WorkDraftCommandsBoundary>
      </ProjectRouteBoundary>
    </PanelPortalBoundary>
  );
}

export function PickerPanel({ api, containerApi }: IDockviewPanelProps<PickerPanelParams>) {
  const { projectId } = useDockviewShell();
  const trees = useProjectTrees(projectId);
  const hasChat = Boolean(containerApi.getPanel("chat"));

  const choose = useCallback(
    (documentId: string) => {
      const found = trees.find(documentId);
      const isNote = found ? classifyDocumentKind(found.file.path) === "note" : false;
      const title = found?.file.name ?? (isNote ? t`Note` : t`Document`);
      const panelId = isNote ? `note:${documentId}` : `doc:${documentId}`;
      const existing = containerApi.getPanel(panelId);
      if (existing) {
        existing.api.moveTo({ group: api.group });
        existing.api.setActive();
        api.close();
        return;
      }
      containerApi.addPanel({
        id: panelId,
        component: isNote ? "note" : "chapter",
        title,
        params: isNote ? { documentId, title } : { kind: "document", documentId, title },
        position: { referenceGroup: api.group },
      });
      api.close();
    },
    [api, containerApi, trees],
  );

  const openChatHere = useCallback(() => {
    const existing = containerApi.getPanel("chat");
    if (existing) {
      existing.api.moveTo({ group: api.group });
      existing.api.setActive();
    } else {
      containerApi.addPanel({
        id: "chat",
        component: "chat",
        title: t`Chat`,
        position: { referenceGroup: api.group },
      });
    }
    api.close();
  }, [api, containerApi]);

  return (
    <PanelPortalBoundary api={api}>
      <div className="flex min-h-0 flex-1 flex-col bg-card">
        {!hasChat ? (
          <div className="flex shrink-0 items-center justify-end border-b border-border-subtle px-3 py-1.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={openChatHere}
              className="h-7 gap-1.5 text-xs"
            >
              <MessageSquare className="size-3.5" aria-hidden />
              <Trans>Open chat here</Trans>
            </Button>
          </div>
        ) : null}
        <div className="flex min-h-0 min-w-0 flex-1 p-2">
          <DocumentChoices
            projectId={projectId}
            current={null}
            showOpenTabs={false}
            targetFolder={null}
            choose={choose}
          />
        </div>
      </div>
    </PanelPortalBoundary>
  );
}

export function DockviewWatermark({ containerApi }: IWatermarkPanelProps) {
  const openChapter = () => {
    if (containerApi.getPanel("main-chapter")) return;
    containerApi.addPanel({
      id: "main-chapter",
      component: "chapter",
      title: t`Documents`,
      params: { kind: "main" },
    });
  };

  const openChat = () => {
    if (containerApi.getPanel("chat")) return;
    containerApi.addPanel({
      id: "chat",
      component: "chat",
      title: t`Chat`,
    });
  };

  return (
    <div className="grid h-full w-full place-items-center bg-chrome p-6">
      <div className="flex flex-col items-center gap-3 text-center">
        <p className="text-sm text-muted-foreground">
          <Trans>No panes open</Trans>
        </p>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={openChapter} className="gap-1.5">
            <FileText className="size-3.5" aria-hidden />
            <Trans>Open document</Trans>
          </Button>
          <Button variant="outline" size="sm" onClick={openChat} className="gap-1.5">
            <MessageSquare className="size-3.5" aria-hidden />
            <Trans>Open chat</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}

export const DOCKVIEW_PANEL_COMPONENTS = {
  chapter: ChapterPanel,
  note: NotePanel,
  chat: ChatPanel,
  picker: PickerPanel,
};
