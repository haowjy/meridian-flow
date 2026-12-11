import type { DockviewApi, DockviewPanelApi } from "dockview-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { OpenDocument } from "@/client/stores";
import { PortalContainerProvider } from "@/components/ui/portal-container";
import type { PopoutNote } from "../note-popout/note-popout-context";
import type { ReviewScopedProjectProps } from "../ProjectView";
import type { ProjectRouteMask } from "../routing/ProjectRouteBoundary";
import type { MainView } from "../views";

export type DockviewPanelKind = "chapter" | "note" | "chat" | "picker";

export type ChapterPanelParams = {
  kind: "main" | "document";
  documentId?: string;
  title?: string;
};

export type NotePanelParams = {
  documentId: string;
  title?: string;
};

export type ChatPanelParams = Record<string, never>;
export type PickerPanelParams = Record<string, never>;

export type DockviewShellBridge = {
  projectId: string;
  editorWorkId: string | null;
  props: ReviewScopedProjectProps;
  main: MainView;
  mainTab: OpenDocument | null;
  mainChat: ReviewScopedProjectProps["chatDisplay"];
  chatRecents: boolean;
  chatThread: string | null;
  mask: ProjectRouteMask;
  trashedId: string | null;
  onNewDocument: (() => void) | undefined;
  showDocumentRecents: () => void;
  api: DockviewApi | null;
  openNote: (note: PopoutNote) => void;
  openChatPanel: () => void;
  openMainChapterPanel: () => void;
};

const DockviewShellContext = createContext<DockviewShellBridge | null>(null);

export function DockviewShellProvider({
  value,
  children,
}: {
  value: DockviewShellBridge;
  children: ReactNode;
}) {
  return <DockviewShellContext.Provider value={value}>{children}</DockviewShellContext.Provider>;
}

export function useDockviewShell(): DockviewShellBridge {
  const ctx = useContext(DockviewShellContext);
  if (!ctx) {
    throw new Error("useDockviewShell must be used inside DockviewShellProvider");
  }
  return ctx;
}

/**
 * Syncs Flow's root theme and text-size attributes onto a popout window's documentElement
 * and keeps them in sync if the user toggles dark mode while the popout is open.
 */
export function syncPopoutWindowTheme(targetDoc: Document): () => void {
  const sourceRoot = window.document.documentElement;
  const targetRoot = targetDoc.documentElement;
  const apply = () => {
    for (const attr of ["data-ui-theme", "data-text-size", "data-focus-keys"]) {
      const val = sourceRoot.getAttribute(attr);
      if (val === null) targetRoot.removeAttribute(attr);
      else targetRoot.setAttribute(attr, val);
    }
    targetDoc.body.className = "h-screen w-screen overflow-hidden bg-chrome text-foreground";
  };
  apply();
  const observer = new MutationObserver(apply);
  observer.observe(sourceRoot, {
    attributes: true,
    attributeFilter: ["data-ui-theme", "data-text-size", "data-focus-keys"],
  });
  return () => observer.disconnect();
}

/**
 * Provides a PortalContainer pointing at the panel's own ownerDocument.body whenever the panel
 * is rendered inside a popout window, so Radix tooltips/menus/popovers appear in that window.
 */
export function PanelPortalBoundary({
  api,
  children,
}: {
  api: DockviewPanelApi;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const sync = () => {
      const ownerDoc = hostRef.current?.ownerDocument;
      if (!ownerDoc || ownerDoc === window.document) {
        setPortalContainer(null);
      } else {
        setPortalContainer(ownerDoc.body);
      }
    };
    sync();
    const disposable = api.onDidLocationChange(() => {
      // Location changes can reparent the panel DOM into the popout window on the next frame.
      sync();
      requestAnimationFrame(sync);
    });
    return () => disposable.dispose();
  }, [api]);

  useEffect(() => {
    const ownerDoc = hostRef.current?.ownerDocument;
    if (!ownerDoc || ownerDoc === window.document) return;
    return syncPopoutWindowTheme(ownerDoc);
  }, [portalContainer]);

  return (
    <div ref={hostRef} className="flex h-full min-h-0 w-full min-w-0 flex-col bg-card">
      <PortalContainerProvider container={portalContainer}>{children}</PortalContainerProvider>
    </div>
  );
}
