import { t } from "@lingui/core/macro";
import {
  type DockviewApi,
  DockviewReact,
  type DockviewReadyEvent,
  type DockviewTheme,
  type SerializedDockview,
} from "dockview-react";
import { PanelLeft } from "lucide-react";
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import { TreeCreationProvider } from "../context/TreeCreationProvider";
import { subscribeTreeReveal } from "../context/tree-reveal";
import { useNewDocument } from "../context/use-new-document";
import {
  NO_HELD_PANELS,
  ResizeHandle,
  SLOT_WIDTH_BOUNDS,
  useDesktopPanels,
  useProjectSurfacePrefsActions,
} from "../layout";
import {
  NOTE_POPOUT_DEFAULT_HEIGHT,
  NOTE_POPOUT_DEFAULT_WIDTH,
  type NotePopoutContextValue,
  NotePopoutExternalProvider,
  type PopoutNote,
} from "../note-popout/note-popout-context";
import type { ReviewScopedProjectProps } from "../ProjectView";
import { useTrashNavigation } from "../routing/ProjectNavigationContext";
import { isProjectRouteMasked, type ProjectRouteMask } from "../routing/ProjectRouteBoundary";
import { LeftSidebar } from "../shell/LeftSidebar";
import { useSidebarTabs } from "../shell/sidebar/sidebar-tabs-store";
import { useChatOnScreen, useHostChatId } from "../side/SideView";
import { useMainItem } from "../views";
import { DockviewGroupActions } from "./DockviewGroupActions";
import { DOCKVIEW_PANEL_COMPONENTS, DockviewWatermark } from "./DockviewPanels";
import { DockviewTab } from "./DockviewTab";
import { type DockviewShellBridge, DockviewShellProvider } from "./dockview-bridge";

const LAYOUT_STORAGE_VERSION = 1;
const CHAT_DEFAULT_WIDTH = 360;

const MERIDIAN_DOCKVIEW_THEME: DockviewTheme = {
  name: "meridian",
  className: "dockview-theme-meridian",
  gap: 6,
  dndTabIndicator: "line",
  dndPanelOverlay: "group",
  dndOverlayBorder: "2px solid var(--color-primary)",
};

function layoutStorageKey(projectId: string): string {
  return `meridian:dockview-layout:${projectId}`;
}

function loadSavedLayout(projectId: string): SerializedDockview | null {
  try {
    const raw = window.localStorage.getItem(layoutStorageKey(projectId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { version, layout } = parsed as { version?: unknown; layout?: SerializedDockview };
    if (version !== LAYOUT_STORAGE_VERSION || !layout || typeof layout !== "object") return null;
    return layout;
  } catch {
    return null;
  }
}

function saveLayout(projectId: string, layout: SerializedDockview): void {
  try {
    window.localStorage.setItem(
      layoutStorageKey(projectId),
      JSON.stringify({ version: LAYOUT_STORAGE_VERSION, layout }),
    );
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

function buildDefaultLayout(api: DockviewApi, chapterTitle: string): void {
  api.addPanel({
    id: "main-chapter",
    component: "chapter",
    title: chapterTitle,
    params: { kind: "main" },
  });
  api.addPanel({
    id: "chat",
    component: "chat",
    title: t`Chat`,
    position: { referencePanel: "main-chapter", direction: "right" },
    initialWidth: CHAT_DEFAULT_WIDTH,
  });
  api.getPanel("main-chapter")?.api.setActive();
}

export function DockviewDesktopProject(props: ReviewScopedProjectProps) {
  const { projectId } = props;
  const panels = useDesktopPanels(NO_HELD_PANELS);
  const { setSlotOpen, setSlotWidth } = useProjectSurfacePrefsActions();
  const railOpen = panels["rail-l"].open;
  const railWidth = panels["rail-l"].width;

  const shellRef = useRef<HTMLDivElement | null>(null);
  const dockHostRef = useRef<HTMLDivElement | null>(null);
  const [dockApi, setDockApi] = useState<DockviewApi | null>(null);
  const dockApiRef = useRef<DockviewApi | null>(null);

  const asked = useSidebarTabs((state) => state.asked);
  const seenAsk = useRef(asked);
  useEffect(() => {
    if (asked === seenAsk.current) return;
    seenAsk.current = asked;
    if (asked && !railOpen) setSlotOpen("rail-l", true);
  });

  const openSidebarForReveal = useRef<() => void>(() => undefined);
  openSidebarForReveal.current = () => {
    if (!railOpen) setSlotOpen("rail-l", true);
  };
  useEffect(
    () =>
      subscribeTreeReveal(({ openSidebar }) => {
        if (openSidebar) openSidebarForReveal.current();
      }),
    [],
  );

  // Keyboard shortcut `[` toggles the fixed left sidebar.
  const railOpenRef = useRef(railOpen);
  railOpenRef.current = railOpen;
  useEffect(() => {
    function isEditableTarget(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return true;
      return target.isContentEditable;
    }
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key !== "[") return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      setSlotOpen("rail-l", !railOpenRef.current);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setSlotOpen]);

  const main = useMainItem();
  const mainChat = props.chatDisplay;
  const mask: ProjectRouteMask = {
    destinationKey: props.routeLocationKey,
    issue: props.routeIssues?.main ?? (mainChat ? undefined : props.routeIssues?.editor),
    unavailable: props.routeIssues?.main ? undefined : props.routeIssues?.unavailable,
    onRetry: props.routeIssues?.main ? undefined : props.onRetryEditorRoute,
    retainWhileLoading: props.retainEditorWhileLoading,
  };
  const masked = isProjectRouteMasked(mask);
  const trashedId = useTrashNavigation().shown ?? null;
  const mainTab = !mainChat && !masked && props.contextLive ? main.document.document : null;

  const open = props.onOpenContextTarget;
  const { canEditSpace } = useSpaceRole(projectId);
  const createDocument = useNewDocument(projectId, props.contextLive ? open : null);
  const onNewDocument = canEditSpace ? createDocument : undefined;
  const showDocumentRecents = useCallback(
    () => void props.routeCommands.showEditorRecents({ replace: false }),
    [props.routeCommands],
  );

  const chatThread = useHostChatId();
  const chatOnScreen = useChatOnScreen();
  const chatRecents = mainChat?.kind === "chat-recents";

  // When a non-note document is navigated to via the route, ensure the main-chapter panel exists & is active.
  const prevMainDocId = useRef<string | null>(mainTab?.documentId ?? null);
  useEffect(() => {
    const docId = mainTab?.documentId ?? null;
    if (!docId || docId === prevMainDocId.current) {
      prevMainDocId.current = docId;
      return;
    }
    prevMainDocId.current = docId;
    const api = dockApiRef.current;
    if (!api) return;
    const existing = api.getPanel("main-chapter");
    if (existing) {
      existing.api.setActive();
    } else {
      api.addPanel({
        id: "main-chapter",
        component: "chapter",
        title: mainTab?.name ?? t`Documents`,
        params: { kind: "main" },
      });
    }
  }, [mainTab]);

  const openNote = useCallback((note: PopoutNote) => {
    const api = dockApiRef.current;
    if (!api) return;
    const panelId = `note:${note.documentId}`;
    const existing = api.getPanel(panelId);
    if (existing) {
      existing.api.setActive();
      return;
    }

    const title = note.title || t`Note`;
    const existingFloat = api.groups.find((group) => group.api.location.type === "floating");
    if (existingFloat) {
      api.addPanel({
        id: panelId,
        component: "note",
        title,
        params: { documentId: note.documentId, title },
        position: { referenceGroup: existingFloat },
      });
      return;
    }

    const hostRect = dockHostRef.current?.getBoundingClientRect();
    const hostWidth = hostRect?.width ?? 1000;
    const hostHeight = hostRect?.height ?? 700;
    const width = Math.min(NOTE_POPOUT_DEFAULT_WIDTH, Math.max(280, hostWidth - 32));
    const height = Math.min(NOTE_POPOUT_DEFAULT_HEIGHT, Math.max(260, hostHeight - 64));
    const x = Math.max(16, Math.round(hostWidth - width - 16));
    const y = 44;

    api.addPanel({
      id: panelId,
      component: "note",
      title,
      params: { documentId: note.documentId, title },
      floating: { width, height, x, y },
    });
  }, []);

  const openChatPanel = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const existing = api.getPanel("chat");
    if (existing) {
      existing.api.setActive();
      return;
    }
    const chapter = api.getPanel("main-chapter");
    api.addPanel({
      id: "chat",
      component: "chat",
      title: t`Chat`,
      position: chapter ? { referencePanel: chapter, direction: "right" } : undefined,
      initialWidth: CHAT_DEFAULT_WIDTH,
    });
  }, []);

  const openMainChapterPanel = useCallback(() => {
    const api = dockApiRef.current;
    if (!api) return;
    const existing = api.getPanel("main-chapter");
    if (existing) {
      existing.api.setActive();
      return;
    }
    api.addPanel({
      id: "main-chapter",
      component: "chapter",
      title: mainTab?.name ?? t`Documents`,
      params: { kind: "main" },
    });
  }, [mainTab?.name]);

  const notePopoutValue = useMemo<NotePopoutContextValue>(
    () => ({
      hostDocumentId: mainTab?.documentId ?? "",
      notes: [],
      activeId: null,
      openNote,
      selectNote: (documentId: string) => {
        dockApiRef.current?.getPanel(`note:${documentId}`)?.api.setActive();
      },
      closeNote: (documentId: string) => {
        dockApiRef.current?.getPanel(`note:${documentId}`)?.api.close();
      },
      closeAll: () => {
        const api = dockApiRef.current;
        if (!api) return;
        for (const panel of [...api.panels]) {
          if (panel.id.startsWith("note:")) panel.api.close();
        }
      },
    }),
    [mainTab?.documentId, openNote],
  );

  const bridgeValue = useMemo<DockviewShellBridge>(
    () => ({
      projectId,
      editorWorkId: props.editorWorkId,
      props,
      main,
      mainTab,
      mainChat,
      chatRecents,
      chatThread,
      mask,
      trashedId,
      onNewDocument,
      showDocumentRecents,
      api: dockApi,
      openNote,
      openChatPanel,
      openMainChapterPanel,
    }),
    [
      projectId,
      props,
      main,
      mainTab,
      mainChat,
      chatRecents,
      chatThread,
      mask,
      trashedId,
      onNewDocument,
      showDocumentRecents,
      dockApi,
      openNote,
      openChatPanel,
      openMainChapterPanel,
    ],
  );

  // Persist layout changes (debounced) per project.
  useEffect(() => {
    if (!dockApi) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const persist = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          saveLayout(projectId, dockApi.toJSON());
        } catch {
          // Ignore transient layout serialization states.
        }
      }, 200);
    };
    const disposable = dockApi.onDidLayoutChange(persist);
    return () => {
      if (timer) clearTimeout(timer);
      disposable.dispose();
    };
  }, [dockApi, projectId]);

  const initialChapterTitleRef = useRef(mainTab?.name ?? t`Documents`);
  initialChapterTitleRef.current = mainTab?.name ?? t`Documents`;

  const handleReady = useCallback(
    (event: DockviewReadyEvent) => {
      const api = event.api;
      dockApiRef.current = api;
      setDockApi(api);

      const saved = loadSavedLayout(projectId);
      if (saved) {
        try {
          api.fromJSON(saved);
          if (api.panels.length > 0) return;
        } catch {
          // Fall through to default layout if saved layout is incompatible.
        }
      }
      buildDefaultLayout(api, initialChapterTitleRef.current);
    },
    [projectId],
  );

  const leftWidth = railOpen ? railWidth : 0;

  return (
    <TreeCreationProvider expandSidebar={() => setSlotOpen("rail-l", true)}>
      <NotePopoutExternalProvider value={notePopoutValue}>
        <DockviewShellProvider value={bridgeValue}>
          <div
            ref={shellRef}
            data-dockview-project-shell
            className="relative flex h-full min-h-0 w-full min-w-0 overflow-hidden bg-chrome"
            style={{ "--project-left-width": `${leftWidth}px` } as CSSProperties}
          >
            {/* Fixed left sidebar (Files), outside dockview */}
            {railOpen ? (
              <aside
                style={{ width: "var(--project-left-width)" }}
                className="relative flex h-full min-h-0 shrink-0 flex-col border-r border-border-subtle bg-chrome"
              >
                <LeftSidebar
                  projectId={projectId}
                  projectTitle={props.projectTitle}
                  titleEdit={props.titleEdit}
                  editorWorkId={props.editorWorkId}
                  chatThreadId={chatOnScreen}
                  contextLive={props.contextLive}
                />
                <div className="absolute inset-y-0 right-0 z-20 w-0 overflow-visible">
                  <ResizeHandle
                    gridRef={shellRef}
                    cssVariableName="--project-left-width"
                    widthPx={leftWidth}
                    minWidthPx={SLOT_WIDTH_BOUNDS["rail-l"].min}
                    maxWidthPx={SLOT_WIDTH_BOUNDS["rail-l"].max}
                    onCommit={(px) => setSlotWidth("rail-l", px)}
                    ariaLabel={t`Resize sidebar`}
                  />
                </div>
              </aside>
            ) : null}

            {/* Left sidebar toggle (matches fixed corner position) */}
            <IconButton
              size="sm"
              label={railOpen ? t`Close sidebar` : t`Open sidebar`}
              aria-expanded={railOpen}
              aria-keyshortcuts="["
              tooltip={
                <span className="inline-flex items-center gap-2">
                  {railOpen ? t`Close sidebar` : t`Open sidebar`}
                  <kbd className="rounded-sm border border-current px-1 font-mono text-[0.7rem] leading-tight">
                    [
                  </kbd>
                </span>
              }
              onClick={() => setSlotOpen("rail-l", !railOpen)}
              data-panel-toggle="left"
              className={cn(
                "absolute top-1 left-2 z-30 text-muted-foreground hover:text-foreground",
                !railOpen && "top-2.5 left-2.5 bg-card/85 shadow-raise backdrop-blur-xs",
              )}
            >
              <PanelLeft aria-hidden />
            </IconButton>

            {/* Dockview workspace to the right of the sidebar */}
            <div ref={dockHostRef} className="relative h-full min-h-0 min-w-0 flex-1 p-1.5">
              <DockviewReact
                key={projectId}
                theme={MERIDIAN_DOCKVIEW_THEME}
                defaultRenderer="always"
                floatingGroupDragHandle="tabbar"
                floatingGroupBounds="boundedWithinViewport"
                disableTabsOverflowList
                components={DOCKVIEW_PANEL_COMPONENTS}
                defaultTabComponent={DockviewTab}
                rightHeaderActionsComponent={DockviewGroupActions}
                watermarkComponent={DockviewWatermark}
                onReady={handleReady}
              />
            </div>
          </div>
        </DockviewShellProvider>
      </NotePopoutExternalProvider>
    </TreeCreationProvider>
  );
}
