import { t } from "@lingui/core/macro";
import { useRouterState } from "@tanstack/react-router";
import {
  AppWindow,
  ChevronDown,
  Loader2,
  Maximize2,
  Minus,
  PictureInPicture2,
  X,
} from "lucide-react";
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { PortalContainerProvider } from "@/components/ui/portal-container";
import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { escapeCssIdent } from "@/lib/css-selector";
import { cn } from "@/lib/utils";
import { DocumentHost } from "../context/DocumentHost";
import {
  useDescribeProjectDocument,
  useOpenInEditor,
  useRegisterNotePopout,
} from "../context/open-project-document";
import {
  moveAlongStrip,
  scrollStripWithWheel,
  TabChipFrame,
  TabCloseButton,
} from "../shell/MainTabStrip";
import { useDocumentPaint } from "../views";
import {
  type ContainerBounds,
  clampGeometry,
  defaultGeometry,
  loadStoredGeometry,
  NOTE_POPOUT_INSET,
  NOTE_POPOUT_MIN_HEIGHT,
  NOTE_POPOUT_MIN_WIDTH,
  type NotePopoutGeometry,
  type PopoutNote,
  saveStoredGeometry,
  useOptionalNotePopout,
} from "./note-popout-context";
import { useNoteWindow } from "./note-window";

const PANE_SETTLE_MS = 350;
const MOVE_DRAG_THRESHOLD_PX = 4;

type ResizeEdge = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

type DragSession =
  | {
      kind: "move";
      pointerId: number;
      startX: number;
      startY: number;
      origin: NotePopoutGeometry;
      moved: boolean;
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

type SourceSpan = { left: number; right: number };

function findChapterElement(chapterId: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(
    `[data-context-editor-document-id="${escapeCssIdent(chapterId)}"]`,
  )) {
    if (!el.closest("[inert]") && el.offsetParent) return el;
  }
  return null;
}

function focusHostChapter(chapterId: string): void {
  const candidates = document.querySelectorAll<HTMLElement>(
    `[data-context-editor-document-id="${escapeCssIdent(chapterId)}"] [contenteditable="true"]`,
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
}: {
  projectId: string;
  editorWorkId: string | null;
}) {
  const popout = useOptionalNotePopout();
  useRegisterNotePopout(popout?.openNote ?? null);
  const accountId = useAccountId();
  const trees = useProjectTrees(projectId);
  const describeDocument = useDescribeProjectDocument(projectId);
  const openInEditor = useOpenInEditor(projectId);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const headerRef = useRef<HTMLDivElement | null>(null);
  const [bounds, setBounds] = useState<ContainerBounds>({ width: 0, height: 0 });
  const boundsRef = useRef<ContainerBounds>(bounds);
  boundsRef.current = bounds;
  const accountIdRef = useRef(accountId);
  accountIdRef.current = accountId;
  const [geometry, setGeometry] = useState<NotePopoutGeometry | null>(() =>
    loadStoredGeometry(accountId),
  );
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<DragSession | null>(null);
  const suppressClickRef = useRef(false);
  const moveCleanupRef = useRef<(() => void) | null>(null);
  const latestGeometryRef = useRef<NotePopoutGeometry | null>(null);

  useEffect(() => () => moveCleanupRef.current?.(), []);

  const open = Boolean(popout && popout.notes.length > 0 && popout.activeId);
  const [windowed, setWindowed] = useState(false);

  useEffect(() => {
    if (!open) setWindowed(false);
  }, [open]);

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

  // Until the writer drags it, each fresh open lands beside the chapter it came from
  // and tracks that chapter pane's size/position as panels resize or close.
  const [placedFor, setPlacedFor] = useState<SourceSpan | null>(null);
  const returnTo = popout?.returnTo ?? null;
  // Write/Chat moves the chapter between main and the side panel: the route changes with it.
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  useLayoutEffect(() => {
    if (!open) {
      setPlacedFor(null);
      return;
    }
    if (geometry !== null || !pathname || bounds.width <= 0) return;

    let observedEl: HTMLElement | null = null;

    const record = (el: HTMLElement) => {
      if (!el.isConnected || el.closest("[inert]") || !el.offsetParent) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      setPlacedFor((prev) =>
        prev && prev.left === rect.left && prev.right === rect.right
          ? prev
          : { left: rect.left, right: rect.right },
      );
    };

    const observer = new ResizeObserver(() => {
      if (observedEl) record(observedEl);
    });

    const attach = () => {
      const el = returnTo ? findChapterElement(returnTo) : null;
      if (el !== observedEl) {
        observer.disconnect();
        observedEl = el;
        if (el) observer.observe(el);
      }
      if (el) record(el);
      // When the source chapter leaves the screen (e.g. Open in editor), keep the current
      // placement instead of falling back to the far right.
    };

    attach();
    const frame = requestAnimationFrame(attach);
    // The panes slide into place after the route changes; re-check once they settle.
    const settled = setTimeout(attach, PANE_SETTLE_MS);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(settled);
    };
  }, [open, geometry, returnTo, pathname, bounds.width]);

  const effectiveGeometry = useMemo(() => {
    if (bounds.width <= 0 || bounds.height <= 0) return null;
    const base = geometry ?? defaultGeometry(bounds, placedFor);
    return clampGeometry(base, bounds);
  }, [bounds, geometry, placedFor]);

  latestGeometryRef.current = effectiveGeometry;

  const activeId = popout?.activeId ?? null;
  const activeNote = popout?.notes.find((note) => note.documentId === activeId) ?? null;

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

  const resolvedDirect = syncDocument ?? activeNote?.document ?? null;

  const [described, setDescribed] = useState<{
    documentId: string;
    document: OpenDocument | null;
    done: boolean;
  } | null>(null);

  useEffect(() => {
    if (!activeId || resolvedDirect) {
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
  }, [activeId, describeDocument, editorWorkId, resolvedDirect]);

  const activeDocument =
    resolvedDirect ?? (described?.documentId === activeId ? described.document : null);
  const activeFailed =
    !resolvedDirect && described?.documentId === activeId && described.done && !described.document;
  const paint = useDocumentPaint(projectId, activeDocument);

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
        const returnTo = popout.returnTo;
        if (returnTo) requestAnimationFrame(() => focusHostChapter(returnTo));
      }
    },
    [popout],
  );

  const handleCloseAll = useCallback(() => {
    if (!popout) return;
    const panel = panelRef.current;
    const hadFocus = Boolean(panel?.contains(panel.ownerDocument.activeElement));
    const returnTo = popout.returnTo;
    setWindowed(false);
    popout.closeAll();
    if (hadFocus && returnTo) {
      requestAnimationFrame(() => focusHostChapter(returnTo));
    }
  }, [popout]);

  const handleOpenInEditor = useCallback(() => {
    if (!popout || !activeId) return;
    const id = activeId;
    const draftId = paint.draft?.draftId;
    const mount =
      activeDocument && activeDocument.kind !== "new" && activeDocument.mountAlias
        ? {
            alias: activeDocument.mountAlias,
            path: activeDocument.path,
            title: activeDocument.name,
          }
        : undefined;
    const workId =
      activeDocument && activeDocument.kind !== "new" && activeDocument.scheme === "scratch"
        ? activeDocument.workId
        : undefined;
    const title = activeDocument?.name ?? activeNote?.title;
    void openInEditor({
      documentId: id,
      to: "editor",
      ...(draftId ? { draftId } : {}),
      ...(mount ? { mount } : {}),
      ...(workId ? { workId } : {}),
      ...(title ? { title } : {}),
    }).then((outcome) => {
      if (outcome.kind === "committed") popout.closeNote(id);
    });
  }, [activeDocument, activeId, activeNote?.title, openInEditor, paint.draft?.draftId, popout]);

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
      if (popout.returnTo) focusHostChapter(popout.returnTo);
    },
    [popout, windowed],
  );

  const beginMove = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    if ((event.target as Element | null)?.closest("[data-note-popout-actions]")) return;
    const origin = latestGeometryRef.current;
    if (!origin) return;
    moveCleanupRef.current?.();

    const session: DragSession = {
      kind: "move",
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      moved: false,
    };
    dragRef.current = session;

    const onWindowMove = (moveEvent: PointerEvent) => {
      const current = dragRef.current;
      if (!current || current.kind !== "move" || current.pointerId !== moveEvent.pointerId) return;
      const dx = moveEvent.clientX - current.startX;
      const dy = moveEvent.clientY - current.startY;
      if (!current.moved) {
        if (Math.hypot(dx, dy) < MOVE_DRAG_THRESHOLD_PX) return;
        current.moved = true;
        setDragging(true);
        try {
          headerRef.current?.setPointerCapture(moveEvent.pointerId);
        } catch {
          // Synthetic or released pointer id.
        }
      }
      const next = clampGeometry(
        {
          ...current.origin,
          x: current.origin.x + dx,
          y: current.origin.y + dy,
        },
        boundsRef.current,
      );
      latestGeometryRef.current = next;
      setGeometry(next);
    };

    const onWindowEnd = (endEvent: PointerEvent) => {
      const current = dragRef.current;
      if (!current || current.kind !== "move" || current.pointerId !== endEvent.pointerId) return;
      const moved = current.moved;
      dragRef.current = null;
      moveCleanupRef.current?.();
      setDragging(false);
      try {
        if (headerRef.current?.hasPointerCapture(endEvent.pointerId)) {
          headerRef.current.releasePointerCapture(endEvent.pointerId);
        }
      } catch {
        // Ignore capture release errors.
      }
      if (moved) {
        suppressClickRef.current = true;
        setTimeout(() => {
          suppressClickRef.current = false;
        }, 0);
        if (latestGeometryRef.current) {
          saveStoredGeometry(accountIdRef.current, latestGeometryRef.current);
        }
      }
    };

    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowEnd);
    window.addEventListener("pointercancel", onWindowEnd);
    moveCleanupRef.current = () => {
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowEnd);
      window.removeEventListener("pointercancel", onWindowEnd);
      moveCleanupRef.current = null;
    };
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

  const handleResizeMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current;
      if (!session || session.kind !== "resize" || session.pointerId !== event.pointerId) return;
      const dx = event.clientX - session.startX;
      const dy = event.clientY - session.startY;
      const { origin, edge } = session;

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

  const endResize = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const session = dragRef.current;
      if (!session || session.kind !== "resize" || session.pointerId !== event.pointerId) return;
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

  const activeTitle = activeId ? resolveNoteTitle(activeId, activeNote?.title) : t`Notes`;
  const windowMount = useNoteWindow(
    windowed && open && projectId ? `flow-notes-${projectId}` : null,
    activeTitle,
    () => setWindowed(false),
  );

  const tabs = popout ? (
    <NotePopoutTabStrip
      notes={popout.notes}
      activeId={activeId}
      activeDraftSurface={paint.draft !== null ? "review" : "page"}
      panelWidth={windowed ? 0 : (effectiveGeometry?.width ?? 0)}
      resolveTitle={resolveNoteTitle}
      onSelect={popout.selectNote}
      onClose={handleCloseNote}
    />
  ) : null;

  const actions = (
    <div data-note-popout-actions className="flex shrink-0 items-center gap-0.5 px-1">
      {windowed ? (
        <IconButton size="xs" label={t`Back into the app`} onClick={() => setWindowed(false)}>
          <PictureInPicture2 className="size-3.5" aria-hidden />
        </IconButton>
      ) : (
        <>
          <IconButton
            size="xs"
            label={t`Minimize notes`}
            onClick={() => popout?.setMinimized(true)}
          >
            <Minus className="size-3.5" aria-hidden />
          </IconButton>
          <IconButton size="xs" label={t`Open in window`} onClick={() => setWindowed(true)}>
            <AppWindow className="size-3.5" aria-hidden />
          </IconButton>
        </>
      )}
      <IconButton size="xs" label={t`Open in editor`} onClick={handleOpenInEditor}>
        <Maximize2 className="size-3.5" aria-hidden />
      </IconButton>
      <IconButton size="xs" label={t`Close notes`} onClick={handleCloseAll}>
        <X className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );

  const body = (
    <div className="page-sheet relative rounded-none border-x-0">
      {activeDocument ? (
        <DocumentHost
          key={activeDocument.documentId}
          projectId={projectId}
          document={activeDocument}
          place="popout"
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
              className="flex h-full flex-col bg-chrome text-foreground"
            >
              <div className="tab-band flex shrink-0 items-stretch">
                {tabs}
                {actions}
              </div>
              {body}
            </section>
          </PortalContainerProvider>,
          windowMount,
        )
      : null;

  // On the body so the writer can park it over either sidebar.
  const overlayPortal = createPortal(
    <div ref={containerRef} className="pointer-events-none fixed inset-0 z-40">
      {open && !windowed && !popout?.minimized && effectiveGeometry ? (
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
            "pointer-events-auto absolute flex flex-col overflow-hidden rounded-lg border border-border bg-chrome text-foreground",
            dragging ? "shadow-modal" : "shadow-float",
          )}
        >
          <div
            ref={headerRef}
            data-note-popout-header
            onPointerDown={beginMove}
            onClickCapture={(event) => {
              if (suppressClickRef.current) {
                suppressClickRef.current = false;
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            className="tab-band flex shrink-0 cursor-grab items-stretch select-none active:cursor-grabbing"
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
              onPointerMove={handleResizeMove}
              onPointerUp={endResize}
              onPointerCancel={endResize}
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

function NotePopoutTabStrip({
  notes,
  activeId,
  activeDraftSurface,
  panelWidth,
  resolveTitle,
  onSelect,
  onClose,
}: {
  notes: readonly PopoutNote[];
  activeId: string | null;
  activeDraftSurface: "page" | "review";
  panelWidth: number;
  resolveTitle: (documentId: string, fallback?: string) => string;
  onSelect: (documentId: string) => void;
  onClose: (documentId: string) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const more = useScrollEdges(stripRef);
  const hasOverflow = more.start || more.end;

  useLayoutEffect(() => {
    stripRef.current
      ?.querySelector<HTMLElement>("[data-active-tab]")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId, notes.length, hasOverflow, panelWidth]);

  return (
    <div className="flex h-full min-w-0 flex-1 items-stretch">
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t`Open notes`}
        onKeyDown={moveAlongStrip}
        onWheel={scrollStripWithWheel}
        data-more-start={more.start || undefined}
        data-more-end={more.end || undefined}
        className="-mx-1.5 flex min-w-0 flex-1 scroll-fade-x items-stretch overflow-x-auto overflow-y-hidden px-1.5 [--scroll-fade:1rem] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {notes.map((note, index) => {
          const isActive = note.documentId === activeId;
          const title = resolveTitle(note.documentId, note.title);
          const previousActive = notes[index - 1]?.documentId === activeId;
          return (
            <TabChipFrame
              key={note.documentId}
              active={isActive}
              surface={isActive ? activeDraftSurface : "page"}
              divider={index > 0 && !isActive && !previousActive}
              className={cn(
                "@container/tab w-40 max-w-48 shrink scroll-mx-4",
                isActive ? "min-w-24" : "min-w-14",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={title}
                tabIndex={isActive ? 0 : -1}
                title={title}
                data-note-popout-tab={note.documentId}
                onClick={() => onSelect(note.documentId)}
                className="focus-ring absolute inset-0"
              />
              <span aria-hidden className="min-w-0 flex-1 truncate text-left text-xs">
                {title}
              </span>
              <TabCloseButton
                name={title}
                active={isActive}
                onClose={() => onClose(note.documentId)}
              />
            </TabChipFrame>
          );
        })}
      </div>
      {hasOverflow ? (
        <div data-note-popout-actions className="flex shrink-0 items-center pl-0.5">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton size="xs" label={t`All open notes`}>
                <ChevronDown className="size-3.5" aria-hidden />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56 max-w-[calc(100vw-1rem)]">
              {notes.map((note) => {
                const title = resolveTitle(note.documentId, note.title);
                return (
                  <DropdownMenuItem
                    key={note.documentId}
                    selected={note.documentId === activeId}
                    onSelect={() => onSelect(note.documentId)}
                    title={title}
                  >
                    <span className="min-w-0 truncate">{title}</span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </div>
  );
}
