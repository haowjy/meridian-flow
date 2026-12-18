import { t } from "@lingui/core/macro";
import { FileQuestion, Trash2 } from "lucide-react";
import { DismissableLayer } from "radix-ui/internal";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAccountId, useShownDocuments } from "@/client/account/account-context";
import { useLiveTabs } from "@/client/project-shell/live-tabs";
import { mainTabKey } from "@/client/project-shell/main-tabs";
import { navigateBrowse, useCurrentBrowseFolder } from "@/client/project-shell/store";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import type { OpenDocument } from "@/client/stores";
import { ignoreFieldEscape } from "@/components/ui/field-escape";
import { WorkDraftCommandsBoundary } from "@/features/draft-review/usePressCommands";
import { focusMain } from "@/features/editor/focus-on-open";
import { cn } from "@/lib/utils";
import { ChatPaneController } from "./ChatPaneController";
import { ChatHome } from "./chat/ChatHome";
import { ChatSurface } from "./chat/ChatSurface";
import { DocumentHost, MainDocumentStatus, TrashedDocumentHost } from "./context/DocumentHost";
import { TreeCreationProvider } from "./context/TreeCreationProvider";
import { subscribeTreeReveal } from "./context/tree-reveal";
import { useDocumentStanding } from "./context/use-document-standing";
import { type NewDocumentSideMeta, useNewDocument } from "./context/use-new-document";
import {
  NO_HELD_PANELS,
  type PanelSlotId,
  type SlotGridHost,
  useDesktopPanels,
  useProjectSurfacePrefsActions,
} from "./layout";
import { pathLeafName } from "./mobile/context-location";
import { NotePopoutHost } from "./note-popout/NotePopoutHost";
import { NotePopoutProvider } from "./note-popout/note-popout-context";
import type { ReviewScopedProjectProps } from "./ProjectView";
import { RecentDocumentsLanding } from "./RecentDocumentsLanding";
import { useChatNavigation } from "./routing/chat-navigation";
import { useTrashNavigation } from "./routing/ProjectNavigationContext";
import { isProjectRouteMasked, ProjectRouteBoundary } from "./routing/ProjectRouteBoundary";
import { useOnOpen } from "./routing/use-on-open";
import { useOpenInMain } from "./routing/use-open-document-in-editor";
import { LeftSidebar } from "./shell/LeftSidebar";
import { MainHeader } from "./shell/MainHeader";
import { UntabbedChip, useMainTabCommands } from "./shell/MainTabStrip";
import type { PaneHeaderRailToggle } from "./shell/PaneHeader";
import { ProjectShell } from "./shell/ProjectShell";
import { useSidebarTabs } from "./shell/sidebar/sidebar-tabs-store";
import { SideHistoryButtons, TabHistoryButtons } from "./shell/TabHistoryButtons";
import { pageSheetClass } from "./shell/tab-chip";
import { DocumentChoices } from "./side/DocumentChoices";
import {
  SideChatHeader,
  SideDocumentHeader,
  SideEmptyHeader,
  SideTrashedDocumentHeader,
} from "./side/SideHeader";
import {
  useChatOnScreen,
  useHostChatId,
  usePlace,
  useSideItem,
  useSideRevealed,
} from "./side/SideView";
import { useMainItem } from "./views";

/** Below sidebar (264) + side panel (360) + 360 for main, the side panel folds so main keeps its room. */
const COMPACT_DESKTOP_QUERY = "(max-width: 983px)";
const NARROW_DESKTOP_QUERY = "(max-width: 767px)";

export function DesktopProject(props: ReviewScopedProjectProps) {
  const { projectId } = props;
  const narrowHold = useNarrowWindowHold();
  const panels = useDesktopPanels(narrowHold.held);
  const { setSlotOpen, setSlotWidth } = useProjectSurfacePrefsActions();
  const setSlotOpenHere = (slot: PanelSlotId, open: boolean) => {
    if (open) narrowHold.openByHand(slot);
    setSlotOpen(slot, open);
  };
  const sidebarToggle: PaneHeaderRailToggle = { open: panels["rail-l"].open };
  const sideToggle: PaneHeaderRailToggle = { open: panels.side.open };
  const sideOpen = panels.side.open;
  const sidebarOver = narrowHold.narrow && panels["rail-l"].open;
  const { foldSidebar } = narrowHold;
  useOnOpen(() => {
    if (!sidebarOver) return;
    foldSidebar();
    focusMain();
  });
  const asked = useSidebarTabs((state) => state.asked);
  const seenAsk = useRef(asked);
  useEffect(() => {
    if (asked === seenAsk.current) return;
    seenAsk.current = asked;
    if (asked && !panels["rail-l"].open) setSlotOpenHere("rail-l", true);
  });
  const openSidebarForReveal = useRef<() => void>(() => undefined);
  openSidebarForReveal.current = () => {
    if (!panels["rail-l"].open) setSlotOpenHere("rail-l", true);
  };
  useEffect(
    () =>
      subscribeTreeReveal(({ openSidebar }) => {
        if (openSidebar) openSidebarForReveal.current();
      }),
    [],
  );
  const revealed = useSideRevealed();
  const seenReveal = useRef(revealed);
  useEffect(() => {
    if (revealed === seenReveal.current) return;
    seenReveal.current = revealed;
    if (!sideOpen) setSlotOpenHere("side", true);
  });

  const main = useMainItem();
  const chat = useChatNavigation();
  const mainChat = props.chatDisplay;
  const mask = {
    destinationKey: props.routeLocationKey,
    issue: props.routeIssues?.main ?? (mainChat ? undefined : props.routeIssues?.editor),
    unavailable: props.routeIssues?.main ? undefined : props.routeIssues?.unavailable,
    onRetry: props.routeIssues?.main ? undefined : props.onRetryEditorRoute,
    retainWhileLoading: props.retainEditorWhileLoading,
  };
  const masked = isProjectRouteMasked(mask);
  const trashNavigation = useTrashNavigation();
  const trashedId = trashNavigation.shown;
  const trashed = useDocumentStanding(projectId, trashedId ?? null);
  const trashedName = trashed.kind === "in-trash" ? trashed.node.name : undefined;
  const mainTab = !mainChat && !masked && props.contextLive ? main.document.document : null;

  const shown = useShownDocuments(projectId);
  const side = useSideItem();
  const sideTab = side.item?.kind === "document" ? side.document : null;
  const sideTrashedId =
    side.item?.kind === "document" && side.trashed ? side.item.documentId : null;
  const { tabs } = useLiveTabs().lanes.document;
  const keptTab =
    shown.find(
      (tab) =>
        tab.documentId !== mainTab?.documentId &&
        tab.documentId !== sideTab?.documentId &&
        tabs.some((open) => open.document.documentId === tab.documentId),
    ) ?? null;

  const open = props.onOpenContextTarget;
  const openInMain = useOpenInMain(projectId, open);
  const { canEditSpace } = useSpaceRole(projectId);
  const createDocument = useNewDocument(projectId, props.contextLive ? open : null);
  const onNewDocument = canEditSpace ? createDocument : undefined;
  const onNewUnfiledDocument = onNewDocument ? () => onNewDocument() : undefined;
  const accountId = useAccountId();
  const showDocumentRecents = () => {
    navigateBrowse(accountId, projectId, null);
    void props.routeCommands.showEditorRecents({ replace: false });
  };
  const mainKey = mainTab ? mainTabKey({ kind: "document", document: mainTab }) : null;
  const tabCommands = useMainTabCommands({ projectId, kind: "document", open, mainKey });

  const documentHost = (tab: OpenDocument, place: "main" | "side" | "kept"): SlotGridHost => ({
    key: `document:${tab.documentId}`,
    slot: place === "main" ? "center" : place === "side" && sideOpen ? "side" : null,
    children: (
      <DocumentHost
        projectId={projectId}
        document={tab}
        place={place}
        visible={place === "main" || (place === "side" && sideOpen)}
        main={place === "main" ? main.document : undefined}
        presentation="desktop"
        editorWorkId={props.editorWorkId}
        header={
          place === "main" ? (
            <MainHeader
              projectId={projectId}
              kind="document"
              open={open}
              mainTab={{ kind: "document", document: tab }}
              onShowHome={showDocumentRecents}
              onNew={onNewUnfiledDocument}
              sidebarToggle={sidebarToggle}
              sideToggle={sideToggle}
            />
          ) : place === "side" ? (
            <SideDocumentHeader
              openTabs={tabs}
              projectId={projectId}
              document={tab}
              onOpenInMain={() => openInMain(tab)}
            />
          ) : null
        }
      />
    ),
  });

  const sideChat = side.item?.kind === "chat" ? side.item : null;
  const chatThread = useHostChatId();
  const chatOnScreen = useChatOnScreen();
  const chatHome = mainChat?.kind === "home";
  const chatInMain = mainChat?.kind === "thread";
  const chatHost: SlotGridHost = {
    key: "chat",
    slot: chatInMain ? "center" : sideChat && sideOpen ? "side" : null,
    children: (
      <ProjectRouteBoundary
        destinationKey={props.routeLocationKey}
        issue={chatInMain ? props.routeIssues?.main : undefined}
      >
        <WorkDraftCommandsBoundary value={props.chatCommands}>
          <ChatSurface
            projectId={projectId}
            threadId={chatThread}
            activeWork={props.chatWork}
            availableWorks={props.availableWorks}
            place={chatInMain ? "main" : "side"}
            presentation="desktop"
            visible={chatInMain || (sideChat !== null && sideOpen)}
            onOpenContextTarget={(target) => void open(target)}
            header={
              chatInMain ? (
                <ChatPaneController
                  projectId={projectId}
                  threadId={mainChat.threadId}
                  open={open}
                  sidebarToggle={sidebarToggle}
                  contextToggle={sideToggle}
                />
              ) : (
                <SideChatHeader
                  projectId={projectId}
                  threadId={chatThread}
                  onOpenInMain={
                    chatThread
                      ? () => void chat.openChat(chatThread)
                      : () => void chat.openChatHome()
                  }
                />
              )
            }
          />
        </WorkDraftCommandsBoundary>
      </ProjectRouteBoundary>
    ),
  };

  // Sorted by key, never by place: React moves a keyed child that falls behind a sibling, and a
  // moved host is re-inserted in the DOM and, under development StrictMode, has its effects
  // replayed with its editor destroyed.
  const documentHosts = [
    ...(mainTab ? [documentHost(mainTab, "main")] : []),
    ...(sideTab && sideTab.documentId !== mainTab?.documentId
      ? [documentHost(sideTab, "side")]
      : []),
    ...(keptTab ? [documentHost(keptTab, "kept")] : []),
  ].sort((a, b) => (a.key < b.key ? -1 : 1));

  const hosts: SlotGridHost[] = [
    {
      key: "sidebar",
      slot: panels["rail-l"].open ? "rail-l" : null,
      children: (
        <SidebarOver over={sidebarOver} onFold={foldSidebar}>
          <LeftSidebar
            projectId={projectId}
            projectTitle={props.projectTitle}
            titleEdit={props.titleEdit}
            editorWorkId={props.editorWorkId}
            chatThreadId={chatOnScreen}
            contextLive={props.contextLive}
          />
        </SidebarOver>
      ),
    },
    ...documentHosts,
    chatHost,
  ];
  if (chatHome || (!mainChat && !mainTab))
    hosts.push({
      key: "main",
      slot: "center",
      children: (
        <main className="flex min-h-0 flex-1 flex-col">
          {chatHome ? (
            <MainHeader
              projectId={projectId}
              kind="chat"
              open={open}
              landing
              onShowHome={() => void chat.openChatHome()}
              sidebarToggle={sidebarToggle}
              sideToggle={sideToggle}
            />
          ) : (
            <MainHeader
              projectId={projectId}
              kind="document"
              open={open}
              landing={!main.document.requested && !trashedId}
              current={
                trashedId ? (
                  <UntabbedChip
                    icon={Trash2}
                    name={trashedName ?? t`Trash`}
                    onClose={tabCommands.closeMain}
                  />
                ) : main.document.requested && mask.issue && mask.issue !== "loading" ? (
                  <UntabbedChip
                    icon={FileQuestion}
                    name={main.document.path ? pathLeafName(main.document.path) : t`Unavailable`}
                    onClose={tabCommands.closeMain}
                  />
                ) : undefined
              }
              onShowHome={showDocumentRecents}
              onNew={onNewUnfiledDocument}
              sidebarToggle={sidebarToggle}
              sideToggle={sideToggle}
            />
          )}
          <div className="page-sheet relative flex min-h-0 flex-1 flex-col">
            {chatHome ? (
              <ChatHome projectId={projectId} />
            ) : (
              <ProjectRouteBoundary {...mask}>
                {!props.contextLive ? null : trashedId ? (
                  <TrashedDocumentHost
                    openChat={chat.openChat}
                    key={trashedId}
                    projectId={projectId}
                    documentId={trashedId}
                    toolbarLeading={<TabHistoryButtons projectId={projectId} open={open} active />}
                  />
                ) : main.document.requested ? (
                  <MainDocumentStatus main={main.document} />
                ) : (
                  <RecentDocumentsLanding
                    projectId={projectId}
                    editorWorkId={props.editorWorkId}
                    onNewDocument={onNewDocument}
                    toolbarLeading={<TabHistoryButtons projectId={projectId} open={open} active />}
                  />
                )}
              </ProjectRouteBoundary>
            )}
          </div>
        </main>
      ),
    });
  if (sideOpen && !sideChat && sideTrashedId)
    hosts.push({
      key: `trashed:${sideTrashedId}`,
      slot: "side",
      children: (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col">
          <SideTrashedDocumentHeader
            openTabs={tabs}
            projectId={projectId}
            documentId={sideTrashedId}
            onOpenInMain={() => void trashNavigation.open(sideTrashedId)}
          />
          <div className={cn(pageSheetClass(true), "relative flex min-h-0 flex-1 flex-col")}>
            <TrashedDocumentHost
              openChat={chat.openChat}
              key={sideTrashedId}
              projectId={projectId}
              documentId={sideTrashedId}
              place="side"
              toolbarLeading={<SideHistoryButtons projectId={projectId} active={sideOpen} />}
            />
          </div>
        </div>
      ),
    });
  if (
    sideOpen &&
    !sideChat &&
    !sideTrashedId &&
    !(sideTab && sideTab.documentId !== mainTab?.documentId)
  )
    hosts.push({
      key: "side-empty",
      slot: "side",
      children: (
        <SideEmpty
          projectId={projectId}
          contextLive={props.contextLive}
          active={sideOpen}
          onOpenInMain={showDocumentRecents}
        />
      ),
    });

  const visibleDocumentId =
    mainTab?.documentId ?? (sideOpen ? (sideTab?.documentId ?? null) : null);

  return (
    <NotePopoutProvider key={projectId} visibleDocumentId={visibleDocumentId}>
      <TreeCreationProvider expandSidebar={() => setSlotOpenHere("rail-l", true)}>
        <ProjectShell
          panels={panels}
          hosts={hosts}
          onSetSlotWidth={setSlotWidth}
          onSetSlotOpen={setSlotOpenHere}
          sidebarOver={sidebarOver}
        />
        <NotePopoutHost projectId={projectId} editorWorkId={props.editorWorkId} />
      </TreeCreationProvider>
    </NotePopoutProvider>
  );
}

function SideEmpty({
  projectId,
  contextLive,
  active,
  onOpenInMain,
}: {
  projectId: string;
  contextLive: boolean;
  active: boolean;
  onOpenInMain: () => void;
}) {
  const accountId = useAccountId();
  const { pending, failed } = useSideItem();
  const folderId = useCurrentBrowseFolder(accountId, projectId);
  const place = usePlace();
  const openInSide = useCallback(
    (documentId: string, meta?: NewDocumentSideMeta) => {
      place({ kind: "document", documentId, ...meta });
    },
    [place],
  );
  const sideOpener = useMemo(
    () => (contextLive ? { kind: "side" as const, openInSide } : null),
    [contextLive, openInSide],
  );
  const onNewDocument = useNewDocument(projectId, sideOpener);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <SideEmptyHeader projectId={projectId} onOpenInMain={onOpenInMain} />
      <div className={cn(pageSheetClass(true, true), "flex min-h-0 flex-1 flex-col")}>
        {pending || failed ? null : (
          <DocumentChoices
            projectId={projectId}
            current={null}
            folderId={folderId}
            onNavigateFolder={(next) => navigateBrowse(accountId, projectId, next)}
            toolbarLeading={<SideHistoryButtons projectId={projectId} active={active} />}
            choose={openInSide}
            onNewDocument={onNewDocument}
          />
        )}
      </div>
    </div>
  );
}

function SidebarOver({
  over,
  onFold,
  children,
}: {
  over: boolean;
  onFold: () => void;
  children: ReactNode;
}) {
  const tabbed = useRef(false);
  return (
    <DismissableLayer.Root
      className="contents"
      onKeyDownCapture={(event) => {
        tabbed.current = event.key === "Tab";
      }}
      onPointerDownCapture={() => {
        tabbed.current = false;
      }}
      onFocusOutside={(event) => {
        if (!tabbed.current) event.preventDefault();
      }}
      onDismiss={over ? onFold : undefined}
      onEscapeKeyDown={(event) => {
        if (!over) return;
        ignoreFieldEscape(event);
        if (event.defaultPrevented) return;
        document.querySelector<HTMLElement>('[data-panel-toggle="left"]')?.focus();
      }}
      onInteractOutside={(event) => {
        const target = event.target instanceof Element ? event.target : null;
        const onPage =
          target?.closest("[data-stable-layout-grid]") &&
          !target.closest('[data-panel-toggle="left"]');
        if (!onPage) event.preventDefault();
      }}
    >
      {children}
    </DismissableLayer.Root>
  );
}

function useNarrowWindowHold() {
  const [held, setHeld] = useState<readonly PanelSlotId[]>(NO_HELD_PANELS);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const compact = window.matchMedia(COMPACT_DESKTOP_QUERY);
    const narrow = window.matchMedia(NARROW_DESKTOP_QUERY);
    const apply = () => {
      const next: PanelSlotId[] = [];
      if (compact.matches) next.push("side");
      if (narrow.matches) next.push("rail-l");
      setHeld(next.length === 0 ? NO_HELD_PANELS : next);
      setNarrow(narrow.matches);
    };
    compact.addEventListener("change", apply);
    narrow.addEventListener("change", apply);
    apply();
    return () => {
      compact.removeEventListener("change", apply);
      narrow.removeEventListener("change", apply);
    };
  }, []);
  const openByHand = useCallback((slot: PanelSlotId) => {
    const other: PanelSlotId = slot === "side" ? "rail-l" : "side";
    const onlyOne = window.matchMedia(COMPACT_DESKTOP_QUERY).matches;
    setHeld((current) => {
      const next: PanelSlotId[] = current.filter((held) => held !== slot && held !== other);
      if (onlyOne) next.push(other);
      return next.length === 0 ? NO_HELD_PANELS : next;
    });
  }, []);
  const foldSidebar = useCallback(() => {
    setHeld((current) => (current.includes("rail-l") ? current : [...current, "rail-l"]));
  }, []);
  return { held, narrow, openByHand, foldSidebar };
}
