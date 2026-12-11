import { t } from "@lingui/core/macro";
import { AppWindow, ArrowUpRight, Loader2, Minimize2, StickyNote, X } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useAccountId } from "@/client/account/account-context";
import { placeTab } from "@/client/project-shell/open-document-from-file";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import type { OpenDocument } from "@/client/stores";
import { IconButton } from "@/components/ui/icon-button";
import { PortalContainerProvider } from "@/components/ui/portal-container";
import { escapeCssIdent } from "@/lib/css-selector";
import { cn } from "@/lib/utils";
import { DocumentHost } from "../context/DocumentHost";
import {
  useDescribeProjectDocument,
  useOpenProjectDocument,
} from "../context/open-project-document";
import {
  type ContainerBounds,
  clampGeometry,
  defaultGeometry,
  loadStoredGeometry,
  NOTE_POPOUT_INSET,
  NOTE_POPOUT_MIN_HEIGHT,
  NOTE_POPOUT_MIN_WIDTH,
  type NotePopoutGeometry,
  saveStoredGeometry,
  useOptionalNotePopout,
} from "./note-popout-context";
import { useNoteWindow } from "./note-window";

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type DragSession =
  | {
      kind: "move";
      pointerId: number;
      startX: number;
      startY: number;
      origin: NotePopoutGeometry;
    }
  | {
      kind: "resize";
      edge: ResizeEdge;
      pointerId: number;
      startX: number;
      startY: number;
      origin: NotePopoutGeometry;
    };

const RESIZE_HANDLES: ReadonlyArray<{ edge: ResizeEdge; className: string }> = [
  { edge: "n", className: "inset-x-2 top-0 h-1.5 cursor-ns-resize" },
  { edge: "s", className: "inset-x-2 bottom-0 h-1.5 cursor-ns-resize" },
  { edge: "e", className: "inset-y-2 right-0 w-1.5 cursor-ew-resize" },
  { edge: "w", className: "inset-y-2 left-0 w-1.5 cursor-ew-resize" },
  { edge: "nw", className: "top-0 left-0 size-3 cursor-nwse-resize" },
  { edge: "ne", className: "top-0 right-0 size-3 cursor-nesw-resize" },
  { edge: "sw", className: "bottom-0 left-0 size-3 cursor-nesw-resize" },
  { edge: "se", className: "bottom-0 right-0 size-3 cursor-nwse-resize" },
];

function focusHostChapter(hostDocumentId: string): void {
  const candidates = document.querySelectorAll<HTMLElement>(
    `[data-context-editor-document-id="${escapeCssIdent(hostDocumentId)}"] [contenteditable="true"]`,
  );
  for (const el of candidates) {
    if (!el.closest("[inert]")) {
      el.focus({ preventScroll: true });
      return;
    }
  }
}

export function NotePopoutHost({
  projectId,
  editorWorkId,
  visible,
}: {
  projectId: string;
  editorWorkId: string | null;
  visible: boolean;
}) {
  const popout = useOptionalNotePopout();
  const accountId = useAccountId();
  const trees = useProjectTrees(projectId);
  const describeDocument = useDescribeProjectDocument(projectId);
  const openDocument = useOpenProjectDocument(projectId);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const [bounds, setBounds] = useState<ContainerBounds>({ width: 0, height: 0 });
  const [geometry, setGeometry] = useState<NotePopoutGeometry | null>(() =>
    loadStoredGeometry(accountId),
  );
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragSession | null>(null);
  const latestGeometryRef = useRef<NotePopoutGeometry | null>(null);

  const open = Boolean(popout && popout.notes.length > 0 && popout.activeId);
  const [windowed, setWindowed] = useState(false);

  useLayoutEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const measure = () => {
      const next = { width: node.clientWidth, height: node.clientHeight };
      setBounds((prev) => (prev.width === next.width && prev.height === next.height ? prev : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    measure();
    return () => observer.disconnect();
  }, []);

  const effectiveGeometry = useMemo(() => {
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    const base = geometry ?? defaultGeometry(bounds);
    return clampGeometry(base, bounds);
  }, [bounds, geometry]);

  latestGeometryRef.current = effectiveGeometry;

  const activeId = popout?.activeId ?? null;

  const syncDocument = useMemo<OpenDocument | null>(() => {
    if (!activeId) return null;
    const found = trees.find(activeId);
    if (!found) return null;
    const placed = placeTab(
      { scheme: found.source.scheme, file: found.file, owner: ownerOfSource(found.source) },
      trees.isComplete,
    );
    return placed.kind === "projected" ? placed.document : null;
  }, [activeId, trees]);

  const [described, setDescribed] = useState<{
    documentId: string;
    document: OpenDocument | null;
    done: boolean;
  } | null>(null);

  useEffect(() => {
    if (!activeId || syncDocument) {
      setDescribed(null);
      return;
    }
    let cancelled = false;
    void describeDocument(activeId, editorWorkId ?? undefined).then(
      (doc) => {
        if (!cancelled) setDescribed({ documentId: activeId, document: doc, done: true });
      },
      () => {
        if (!cancelled) setDescribed({ documentId: activeId, document: null, done: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeId, describeDocument, editorWorkId, syncDocument]);

  const activeDocument =
    syncDocument ?? (described?.documentId === activeId ? described.document : null);
  const activeFailed =
    !syncDocument && described?.documentId === activeId && described.done && !described.document;

  const resolveNoteTitle = useCallback(
    (documentId: string, fallback?: string) => {
      const found = trees.find(documentId);
      if (found?.file.name) return found.file.name;
      if (fallback) return fallback;
      return t`Note`;
    },
    [trees],
  );

  const handleCloseNote = useCallback(
    (documentId: string) => {
      if (!popout) return;
      const closingLast = popout.notes.length === 1 && popout.notes[0]?.documentId === documentId;
      const panel = panelRef.current;
      const hadFocus = Boolean(panel?.contains(panel.ownerDocument.activeElement));
      popout.closeNote(documentId);
      if (closingLast && hadFocus) {
        const hostId = popout.hostDocumentId;
        requestAnimationFrame(() => focusHostChapter(hostId));
      }
    },
    [popout],
  );

  const handleCloseAll = useCallback(() => {
    if (!popout) return;
    const panel = panelRef.current;
    const hadFocus = Boolean(panel?.contains(panel.ownerDocument.activeElement));
    const hostId = popout.hostDocumentId;
    setWindowed(false);
    popout.closeAll();
    if (hadFocus) {
      requestAnimationFrame(() => focusHostChapter(hostId));
    }
  }, [popout]);

  const handleOpenInTab = useCallback(() => {
    if (!popout || !activeId) return;
    const id = activeId;
    popout.closeNote(id);
    void openDocument({
      documentId: id,
      workId: editorWorkId ?? undefined,
    });
  }, [activeId, editorWorkId, openDocument, popout]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (event.key !== "Escape" || !popout || windowed) return;
      const target = event.target instanceof Element ? event.target : null;
      const inProse = Boolean(target?.closest(".ProseMirror"));
      const popupOpen = Boolean(
        event.currentTarget.ownerDocument.querySelector(
          '[role="menu"], [role="listbox"], [role="dialog"]',
        ),
      );
      if (popupOpen) return;
      if (event.defaultPrevented && !inProse) return;
      event.preventDefault();
      event.stopPropagation();
      focusHostChapter(popout.hostDocumentId);
    },
    [popout, windowed],
  );

  const beginMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest("button")) return;
    const origin = latestGeometryRef.current;
    if (!origin) return;
    event.preventDefault();
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic or released pointer id.
    }
    dragRef.current = {
      kind: "move",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
    };
    setDragging(true);
  }, []);

  const beginResize = useCallback(
    (edge: ResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const origin = latestGeometryRef.current;
      if (!origin) return;
      event.preventDefault();
      event.stopPropagation();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic or released pointer id.
      }
      dragRef.current = {
        kind: "resize",
        edge,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin,
      };
      setDragging(true);
    },
    [],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      const { origin } = session;

      if (session.kind === "move") {
        const next = clampGeometry(
          {
            ...origin,
            x: origin.x + dx,
            y: origin.y + dy,
          },
          bounds,
        );
        latestGeometryRef.current = next;
        setGeometry(next);
        return;
      }

      const edge = session.edge;
      const maxWidth = Math.max(160, bounds.width - NOTE_POPOUT_INSET * 2);
      const maxHeight = Math.max(160, bounds.height - NOTE_POPOUT_INSET * 2);
      const minW = Math.min(NOTE_POPOUT_MIN_WIDTH, maxWidth);
      const minH = Math.min(NOTE_POPOUT_MIN_HEIGHT, maxHeight);

      let { x, y, width, height } = origin;
      const right = origin.x + origin.width;
      const bottom = origin.y + origin.height;

      if (edge.includes("e")) {
        width = Math.max(minW, Math.min(origin.width + dx, bounds.width - NOTE_POPOUT_INSET - x));
      }
      if (edge.includes("w")) {
        const nextX = Math.max(NOTE_POPOUT_INSET, Math.min(origin.x + dx, right - minW));
        width = right - nextX;
        x = nextX;
      }
      if (edge.includes("s")) {
        height = Math.max(
          minH,
          Math.min(origin.height + dy, bounds.height - NOTE_POPOUT_INSET - y),
        );
      }
      if (edge.includes("n")) {
        const nextY = Math.max(NOTE_POPOUT_INSET, Math.min(origin.y + dy, bottom - minH));
        height = bottom - nextY;
        y = nextY;
      }

      const next = clampGeometry({ x, y, width, height }, bounds);
      latestGeometryRef.current = next;
      setGeometry(next);
    },
    [bounds],
  );

  const endDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current;
      if (!session || session.pointerId !== event.pointerId) return;
      dragRef.current = null;
      setDragging(false);
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore capture release errors.
      }
      if (latestGeometryRef.current) {
        saveStoredGeometry(accountId, latestGeometryRef.current);
      }
    },
    [accountId],
  );

  const activeTitle = activeId ? resolveNoteTitle(activeId) : t`Notes`;
  const windowMount = useNoteWindow(
    windowed && open && projectId ? `flow-notes-${projectId}` : null,
    activeTitle,
    () => setWindowed(false),
  );

  const tabs = popout ? (
    <div
      role="tablist"
      aria-label={t`Open notes`}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {popout.notes.map((note) => {
        const isActive = note.documentId === activeId;
        const title = resolveNoteTitle(note.documentId, note.title);
        return (
          <div
            key={note.documentId}
            data-note-popout-tab={note.documentId}
            data-active={isActive ? "true" : undefined}
            className={cn(
              "group flex h-6 max-w-44 shrink-0 items-center rounded-md border transition-colors",
              isActive
                ? "border-border-subtle bg-card text-foreground shadow-raise"
                : "border-transparent text-muted-foreground hover:bg-ink-fill hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => popout.selectNote(note.documentId)}
              className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-l-md pl-2 pr-1 text-left focus-visible:outline-2 focus-visible:outline-focus"
            >
              <StickyNote className="size-3 shrink-0 opacity-75" aria-hidden />
              <span className="truncate text-xs leading-none font-medium">{title}</span>
            </button>
            <button
              type="button"
              aria-label={t`Close ${title}`}
              onClick={() => handleCloseNote(note.documentId)}
              className={cn(
                "mr-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus",
                !isActive && "opacity-70 group-hover:opacity-100",
              )}
            >
              <X className="size-3" aria-hidden />
            </button>
          </div>
        );
      })}
    </div>
  ) : null;

  const actions = (
    <div className="flex shrink-0 items-center gap-0.5 pl-1">
      {windowed ? (
        <IconButton size="xs" label={t`Back into the app`} onClick={() => setWindowed(false)}>
          <Minimize2 className="size-3.5" aria-hidden />
        </IconButton>
      ) : (
        <IconButton size="xs" label={t`Open in window`} onClick={() => setWindowed(true)}>
          <AppWindow className="size-3.5" aria-hidden />
        </IconButton>
      )}
      <IconButton size="xs" label={t`Open in tab`} onClick={handleOpenInTab}>
        <ArrowUpRight className="size-3.5" aria-hidden />
      </IconButton>
      <IconButton size="xs" label={t`Close notes`} onClick={handleCloseAll}>
        <X className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );

  const body = (
    <div className="relative flex min-h-0 flex-1 flex-col bg-card">
      {activeDocument ? (
        <DocumentHost
          key={activeDocument.documentId}
          projectId={projectId}
          document={activeDocument}
          place="side"
          popout
          visible
          presentation="desktop"
          editorWorkId={editorWorkId}
        />
      ) : activeFailed ? (
        <div className="grid h-full place-items-center px-4 text-center text-xs text-muted-foreground">
          {t`Couldn't open this note.`}
        </div>
      ) : (
        <div className="grid h-full place-items-center text-muted-foreground">
          <Loader2 className="size-4 animate-spin" aria-hidden />
        </div>
      )}
    </div>
  );

  const windowPortal =
    windowed && open && windowMount
      ? createPortal(
          <PortalContainerProvider value={windowMount}>
            <section
              ref={panelRef}
              data-note-window
              aria-label={t`Notes`}
              className="flex h-full flex-col bg-card text-foreground"
            >
              <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border-subtle bg-muted/35 px-1.5">
                {tabs}
                {actions}
              </div>
              {body}
            </section>
          </PortalContainerProvider>,
          windowMount,
        )
      : null;

  // On the body so the writer can park it over either sidebar; a hidden kept-alive chapter hides its popout.
  const overlayPortal = createPortal(
    <div
      ref={containerRef}
      className={cn("pointer-events-none fixed inset-0 z-40", !visible && "hidden")}
    >
      {open && !windowed && effectiveGeometry ? (
        <section
          ref={panelRef}
          data-note-popout
          aria-label={t`Notes`}
          onKeyDown={handleKeyDown}
          style={{
            left: effectiveGeometry.x,
            top: effectiveGeometry.y,
            width: effectiveGeometry.width,
            height: effectiveGeometry.height,
          }}
          className={cn(
            "pointer-events-auto absolute flex flex-col overflow-hidden rounded-lg border border-border bg-card text-foreground",
            dragging ? "shadow-modal" : "shadow-float",
          )}
        >
          <div
            data-note-popout-header
            onPointerDown={beginMove}
            onPointerMove={handlePointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
            className="flex h-9 shrink-0 cursor-grab items-center gap-1 border-b border-border-subtle bg-muted/35 px-1.5 select-none active:cursor-grabbing"
          >
            {tabs}
            {actions}
          </div>
          {body}
          {RESIZE_HANDLES.map(({ edge, className }) => (
            <div
              key={edge}
              data-popout-resize={edge}
              onPointerDown={beginResize(edge)}
              onPointerMove={handlePointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
              className={cn("absolute z-20 touch-none", className)}
            />
          ))}
        </section>
      ) : null}
    </div>,
    document.body,
  );

  return (
    <>
      {windowPortal}
      {overlayPortal}
    </>
  );
}
