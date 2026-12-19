import { t } from "@lingui/core/macro";
import { addressTitle } from "@meridian/contracts";
import { entryTitle } from "@meridian/contracts/protocol";
import { useBlocker } from "@tanstack/react-router";
import { Maximize2, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { isThreadAwaitingCreation } from "@/client/chat-submissions";
import { useLiveTabs } from "@/client/project-shell/live-tabs";
import { useDismissalFocus } from "@/components/ui/dialog";
import { IconButton } from "@/components/ui/icon-button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { ChatFilesMenu } from "@/features/chat/ChatFilesMenu";
import { WorkDraftCommandsBoundary } from "@/features/draft-review/usePressCommands";
import { ChatHome } from "../chat/ChatHome";
import { ChatSurface } from "../chat/ChatSurface";
import { fileKindIcon } from "../context/context-file-icon";
import { DocumentHost, MainDocumentStatus, TrashedDocumentHost } from "../context/DocumentHost";
import { subscribeTreeReveal } from "../context/tree-reveal";
import { useDocumentStanding } from "../context/use-document-standing";
import { useNewDocument } from "../context/use-new-document";
import type { ReviewScopedProjectProps } from "../ProjectView";
import { PanePlaceContext } from "../pane-place";
import { RecentDocumentsLanding } from "../RecentDocumentsLanding";
import { useChatNavigation } from "../routing/chat-navigation";
import { useTrashNavigation } from "../routing/ProjectNavigationContext";
import { ProjectRouteBoundary } from "../routing/ProjectRouteBoundary";
import { useOnOpen } from "../routing/use-on-open";
import { useOpenInMain } from "../routing/use-open-document-in-editor";
import { useSidebarTabs } from "../shell/sidebar/sidebar-tabs-store";
import { useSideChatName } from "../side/SideHeader";
import { SidePicker } from "../side/SidePicker";
import { useChatOnScreen, useHostChatId, useSideItem, useSideRevealed } from "../side/SideView";
import { useMainItem } from "../views";
import { ChatBreadcrumb } from "./ChatBreadcrumb";
import { MobileBreadcrumb, type MobileBreadcrumbSegment } from "./MobileBreadcrumb";
import { MobileChatHost } from "./MobileChatHost";
import { MobileKeyboardAware } from "./MobileKeyboardAware";
import { MobileSideSheetHeader } from "./MobileSideSheetHeader";
import { MobileTopBar } from "./MobileTopBar";
import { NavigationDrawer } from "./NavigationDrawer";

type MobileProjectProps = ReviewScopedProjectProps;

export function MobileProject(props: MobileProjectProps) {
  const chat = useChatNavigation();
  const onChat = props.chatDisplay !== null;
  const accountId = useAccountId();
  const [sheetOpen, setSheetOpen] = useState(
    () => !onChat && isThreadAwaitingCreation(accountId, chat.lastShownChatId),
  );
  useOnOpen(() => setSheetOpen(false));
  const revealed = useSideRevealed();
  const seenReveal = useRef(revealed);
  useEffect(() => {
    if (revealed === seenReveal.current) return;
    seenReveal.current = revealed;
    setSheetOpen(true);
  }, [revealed]);
  const [drawerOpen, setDrawerOpen] = useState(false);
  useEffect(
    () =>
      subscribeTreeReveal(({ openSidebar }) => {
        if (openSidebar) setDrawerOpen(true);
      }),
    [],
  );
  const asked = useSidebarTabs((state) => state.asked);
  useEffect(() => {
    if (asked) setDrawerOpen(true);
  }, [asked]);
  const trashedId = useTrashNavigation().shown;
  const trashed = useDocumentStanding(props.projectId, trashedId ?? null);
  const trashedName = trashed.kind === "in-trash" ? entryTitle(trashed.node) : undefined;
  const crumbs = trashedId
    ? [{ label: trashedName ?? t`Trash` }]
    : contextBreadcrumbSegments(props);
  const side = useSideItem();
  const sheetChat = useHostChatId();
  const sideChat = side.item?.kind === "chat" ? side.item : null;
  const sideTab = side.item?.kind === "document" ? side.document : null;
  const chatName = useSideChatName(props.projectId, sideChat?.chatId ?? sheetChat);
  const sheetName = (sideTab ? entryTitle(sideTab) : null) ?? (sideChat ? chatName : null);
  const chatOnScreen = useChatOnScreen();
  const mainChatId = props.chatDisplay?.kind === "thread" ? props.chatDisplay.threadId : null;
  const openInMain = useOpenInMain(props.projectId, props.onOpenContextTarget);
  const SheetIcon = sideTab ? fileKindIcon(sideTab) : MessageSquare;
  const sheet = useDismissalFocus(setSheetOpen);
  const closeSheet = () => sheet.onOpenChange(false);
  const sheetVisible = sheetOpen && sheetName !== null;
  useBlocker({
    shouldBlockFn: ({ action }) => {
      if (action !== "BACK" || !sheetVisible) return false;
      closeSheet();
      return true;
    },
    enableBeforeUnload: false,
  });
  const { tabs } = useLiveTabs().lanes.document;
  const sheetTitle = sheetName ? (
    <SidePicker
      projectId={props.projectId}
      name={sheetName}
      openTabs={tabs}
      icon={<SheetIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
    />
  ) : null;

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col bg-background text-foreground"
      data-phone-shell="true"
    >
      <MobileTopBar
        onChat={onChat}
        projectTitle={props.projectTitle}
        onOpenDrawer={() => setDrawerOpen(true)}
        breadcrumb={
          props.chatDisplay?.kind === "thread" ? (
            <ChatBreadcrumb projectId={props.projectId} threadId={props.chatDisplay.threadId} />
          ) : crumbs.length > 0 ? (
            <MobileBreadcrumb segments={crumbs} />
          ) : undefined
        }
        chatAction={
          sheetName ? (
            <button
              type="button"
              aria-label={t`Show ${sheetName}`}
              onClick={() => setSheetOpen(true)}
              className="focus-ring flex h-11 max-w-36 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-muted-foreground"
            >
              <SheetIcon className="size-5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate text-xs">{sheetName}</span>
            </button>
          ) : undefined
        }
        actions={
          onChat ? <ChatFilesMenu projectId={props.projectId} threadId={mainChatId} /> : undefined
        }
      />
      <main className="main-pane flex min-h-0 flex-1 flex-col overflow-hidden">
        <ProjectRouteBoundary
          destinationKey={props.routeLocationKey}
          retainWhileLoading={props.retainEditorWhileLoading}
          onRetry={props.routeIssues?.main ? undefined : props.onRetryEditorRoute}
          unavailable={props.routeIssues?.main ? undefined : props.routeIssues?.unavailable}
          issue={props.routeIssues?.main ?? (onChat ? undefined : props.routeIssues?.editor)}
        >
          <PanePlaceContext.Provider value="main">
            {renderActiveView(props)}
          </PanePlaceContext.Provider>
        </ProjectRouteBoundary>
      </main>
      <Sheet open={sheetVisible} onOpenChange={sheet.onOpenChange}>
        <SheetContent
          side="right"
          showCloseButton={false}
          {...sheet.content}
          className="w-full max-w-full gap-0 p-0 sm:max-w-full"
        >
          <SheetTitle className="sr-only">{sheetName ?? t`Beside`}</SheetTitle>
          <SheetDescription className="sr-only">{t`Beside your current screen`}</SheetDescription>
          {sideTab ? (
            <DocumentHost
              key={sideTab.documentId}
              projectId={props.projectId}
              document={sideTab}
              place="side"
              visible
              presentation="phone"
              editorWorkId={props.editorWorkId}
              header={
                <MobileSideSheetHeader
                  title={sheetTitle}
                  actions={<OpenInMainButton onOpen={() => openInMain(sideTab)} />}
                  onClose={closeSheet}
                />
              }
            />
          ) : (
            <WorkDraftCommandsBoundary value={props.chatCommands}>
              <MobileKeyboardAware>
                <ChatSurface
                  projectId={props.projectId}
                  threadId={sheetChat}
                  activeWork={props.chatWork}
                  availableWorks={props.availableWorks}
                  place="side"
                  presentation="phone"
                  header={
                    <MobileSideSheetHeader
                      title={sheetTitle}
                      actions={
                        <>
                          <ChatFilesMenu projectId={props.projectId} threadId={sheetChat} />
                          <OpenInMainButton
                            onOpen={() =>
                              void (sheetChat ? chat.openChat(sheetChat) : chat.openChatHome())
                            }
                          />
                        </>
                      }
                      onClose={closeSheet}
                    />
                  }
                  visible
                  onOpenContextTarget={(target) => void props.onOpenContextTarget(target)}
                />
              </MobileKeyboardAware>
            </WorkDraftCommandsBoundary>
          )}
        </SheetContent>
      </Sheet>
      <NavigationDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        projectId={props.projectId}
        projectTitle={props.projectTitle}
        titleEdit={props.titleEdit}
        editorWorkId={props.editorWorkId}
        contextLive={props.contextLive}
        chatThreadId={chatOnScreen}
      />
    </div>
  );
}

function OpenInMainButton({ onOpen }: { onOpen: () => void }) {
  return (
    <div className="flex shrink-0 items-center">
      <IconButton size="sm" label={t`Open in main`} onClick={onOpen}>
        <Maximize2 aria-hidden />
      </IconButton>
    </div>
  );
}

function renderActiveView(props: MobileProjectProps) {
  if (props.chatDisplay?.kind === "home") return <ChatHome projectId={props.projectId} />;
  if (props.chatDisplay) {
    return (
      <WorkDraftCommandsBoundary value={props.chatCommands}>
        <MobileChatHost
          projectId={props.projectId}
          threadId={props.chatDisplay.threadId}
          activeWork={props.chatWork}
          availableWorks={props.availableWorks}
          onOpenContextTarget={props.onOpenContextTarget}
        />
      </WorkDraftCommandsBoundary>
    );
  }
  return <PhoneMain {...props} />;
}

function PhoneMain(props: MobileProjectProps) {
  const main = useMainItem();
  const trashedId = useTrashNavigation().shown;
  const { openChat } = useChatNavigation();
  const onNewDocument = useNewDocument(
    props.projectId,
    props.contextLive ? props.onOpenContextTarget : null,
  );
  if (!props.contextLive || props.editorScope.status !== "ready") return null;
  if (props.routeIssues?.editor && !props.retainEditorWhileLoading) return null;
  if (trashedId)
    return (
      <TrashedDocumentHost
        openChat={openChat}
        key={trashedId}
        projectId={props.projectId}
        documentId={trashedId}
      />
    );
  if (!main.document.requested)
    return (
      <RecentDocumentsLanding
        projectId={props.projectId}
        editorWorkId={props.editorWorkId}
        onNewDocument={onNewDocument}
      />
    );
  const tab = main.document.document;
  if (!tab) return <MainDocumentStatus main={main.document} />;
  return (
    <DocumentHost
      key={tab.documentId}
      projectId={props.projectId}
      document={tab}
      place="main"
      visible
      main={main.document}
      presentation="phone"
      editorWorkId={props.editorWorkId}
    />
  );
}

function contextBreadcrumbSegments(props: ReviewScopedProjectProps): MobileBreadcrumbSegment[] {
  if (props.chatDisplay) return [];
  return props.activeContextPath
    ? [{ label: addressTitle(props.activeContextPath) ?? props.activeContextPath }]
    : [];
}
