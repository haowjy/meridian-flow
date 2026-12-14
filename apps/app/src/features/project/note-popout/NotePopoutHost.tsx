import { t } from "@lingui/core/macro";
import { useRouterState } from "@tanstack/react-router";
import {
  AppWindow,
  ChevronDown,
  Home,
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
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { useScrollEdges } from "@/hooks/use-scroll-edges";
import { escapeCssIdent } from "@/lib/css-selector";
import { cn } from "@/lib/utils";
import { DocumentHost } from "../context/DocumentHost";
import { focusEditorProse } from "../context/DocumentIdentityBar";
import {
  useDescribeProjectDocument,
  useOpenInEditor,
  useRegisterNotePopout,
} from "../context/open-project-document";
import { BandIconButton } from "../shell/BandIconButton";
import {
  moveAlongStrip,
  scrollStripWithWheel,
  TabChipFrame,
  TabCloseButton,
} from "../shell/MainTabStrip";
import { tabStripScrollerClass } from "../shell/tab-chip";
import { useDocumentPaint } from "../views";
import { NotePopoutHome } from "./NotePopoutHome";
import { useResolvedNoteLinks } from "./note-links";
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

type DragSession = {
  pointerId: number;
  startX: number;
  startY: number;
  origin: NotePopoutGeometry;
  moved: boolean;
  captureTarget: HTMLElement | null;
} & ({ kind: "move" } | { kind: "resize"; edge: ResizeEdge });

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

function findPaneDocumentElement(documentId: string): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(
    `[data-context-editor-document-id="${escapeCssIdent(documentId)}"]`,
  )) {
    if (!el.closest("[inert], [data-note-popout], [data-note-window]") && el.offsetParent) {
      return el;
    }
  }
  return null;
}

function resizeGeometry(
  origin: NotePopoutGeometry,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  bounds: ContainerBounds,
): NotePopoutGeometry {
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
    height = Math.max(minH, Math.min(origin.height + dy, bounds.height - NOTE_POPOUT_INSET - y));
  }
  if (edge.includes("n")) {
    const nextY = Math.max(NOTE_POPOUT_INSET, Math.min(origin.y + dy, bottom - minH));
    height = bottom - nextY;
    y = nextY;
  }

  return clampGeometry({ x, y, width, height }, bounds);
}

export function NotePopoutHost({
  projectId,
  editorWorkId,
  visibleDocumentId,
}: {
  projectId: string;
  editorWorkId: string | null;
  visibleDocumentId: string | null;
}) {
  const popout = useOptionalNotePopout();
  useRegisterNotePopout(popout?.openNote ?? null);
  const accountId = useAccountId();
  const shownVersion = useTreeVersion();
  const visiblePage =
    visibleDocumentId && popout ? (popout.pages[visibleDocumentId] ?? null) : null;
  const activeVersion = visiblePage?.draftId ? draftTreeVersion(visiblePage.draftId) : shownVersion;
  const trees = useProjectTrees(projectId, { version: activeVersion });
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
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const latestGeometryRef = useRef<NotePopoutGeometry | null>(null);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  const mode = popout?.mode ?? "closed";
  const open = mode !== "closed";
  const windowed = mode === "window";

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

  // Until the writer drags it, each fresh open lands beside the visible document pane
  // (preferring the source chapter when on screen) and tracks it across mode switches,
  // pane navigation, and side-panel resizes.
  const [placedFor, setPlacedFor] = useState<SourceSpan | null>(null);
  const anchorId = visibleDocumentId ?? popout?.returnTo ?? null;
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
      if (
        !el.isConnected ||
        el.closest("[inert], [data-note-popout], [data-note-window]") ||
        !el.offsetParent
      ) {
        return;
      }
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
      const el = anchorId ? findPaneDocumentElement(anchorId) : null;
      if (el !== observedEl) {
        observer.disconnect();
        observedEl = el;
        if (el) observer.observe(el);
      }
      if (el) record(el);
      // When no document is visible in either pane (e.g. Recently opened or empty side),
      // keep the current placement instead of jumping to the far right.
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
  }, [open, geometry, anchorId, pathname, bounds.width]);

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
  const spaceSource = trees.sources.find((source) => source.scheme === "space");
  const spaceTree = spaceSource ? trees.tree(spaceSource.id) : null;
  const activeDraftId = paint.draft?.draftId ?? activeVersion.view.draft ?? null;
  const noteLinks = useResolvedNoteLinks(projectId, activeDraftId, spaceTree, {
    enabled: open && activeId !== null,
  });
  const activeNoteInfo = activeId ? noteLinks.noteInfo(activeId) : null;

  const resolveNoteTitle = useCallback(
    (documentId: string, fallback?: string) => {
      const found = trees.find(documentId);
      if (found?.file.name) return found.file.name;
      if (fallback) return fallback;
      return t`Note`;
    },
    [trees],
  );

  const closeWithFocusReturn = useCallback(
    (close: () => void, shouldReturnFocus: boolean) => {
      const panel = panelRef.current;
      const hadFocus =
        shouldReturnFocus && Boolean(panel?.contains(panel.ownerDocument.activeElement));
      const target = popout?.returnTo ?? null;
      close();
      if (hadFocus && target) {
        requestAnimationFrame(() => focusEditorProse(target, { preventScroll: true }));
      }
    },
    [popout?.returnTo],
  );

  const handleCloseNote = useCallback(
    (documentId: string) => {
      popout?.closeNote(documentId);
    },
    [popout],
  );

  const handleCloseAll = useCallback(() => {
    if (!popout) return;
    closeWithFocusReturn(() => {
      popout.closeAll();
    }, true);
  }, [closeWithFocusReturn, popout]);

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
      if (popout.returnTo) focusEditorProse(popout.returnTo, { preventScroll: true });
    },
    [popout, windowed],
  );

  const startDrag = useCallback((session: DragSession) => {
    dragCleanupRef.current?.();
    dragRef.current = session;

    const onWindowMove = (moveEvent: PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== moveEvent.pointerId) return;
      const dx = moveEvent.clientX - current.startX;
      const dy = moveEvent.clientY - current.startY;
      if (!current.moved) {
        const distance = Math.hypot(dx, dy);
        if (current.kind === "move" ? distance < MOVE_DRAG_THRESHOLD_PX : distance === 0) return;
        current.moved = true;
        setDragging(true);
        try {
          current.captureTarget?.setPointerCapture(moveEvent.pointerId);
        } catch {
          // Synthetic or released pointer id.
        }
      }
      const next =
        current.kind === "move"
          ? clampGeometry(
              {
                ...current.origin,
                x: current.origin.x + dx,
                y: current.origin.y + dy,
              },
              boundsRef.current,
            )
          : resizeGeometry(current.origin, current.edge, dx, dy, boundsRef.current);
      latestGeometryRef.current = next;
      setGeometry(next);
    };

    const onWindowEnd = (endEvent: PointerEvent) => {
      const current = dragRef.current;
      if (current?.pointerId !== endEvent.pointerId) return;
      dragRef.current = null;
      dragCleanupRef.current?.();
      setDragging(false);
      try {
        if (current.captureTarget?.hasPointerCapture(endEvent.pointerId)) {
          current.captureTarget.releasePointerCapture(endEvent.pointerId);
        }
      } catch {
        // Ignore capture release errors.
      }
      if (current.moved) {
        if (current.kind === "move") {
          suppressClickRef.current = true;
          setTimeout(() => {
            suppressClickRef.current = false;
          }, 0);
        }
        if (latestGeometryRef.current) {
          saveStoredGeometry(accountIdRef.current, latestGeometryRef.current);
        }
      }
    };

    window.addEventListener("pointermove", onWindowMove);
    window.addEventListener("pointerup", onWindowEnd);
    window.addEventListener("pointercancel", onWindowEnd);
    dragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onWindowMove);
      window.removeEventListener("pointerup", onWindowEnd);
      window.removeEventListener("pointercancel", onWindowEnd);
      dragCleanupRef.current = null;
    };
  }, []);

  const beginMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      if ((event.target as Element | null)?.closest("[data-note-popout-actions]")) return;
      const origin = latestGeometryRef.current;
      if (!origin) return;
      startDrag({
        kind: "move",
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin,
        moved: false,
        captureTarget: headerRef.current,
      });
    },
    [startDrag],
  );

  const beginResize = useCallback(
    (edge: ResizeEdge) => (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      const origin = latestGeometryRef.current;
      if (!origin) return;
      event.preventDefault();
      event.stopPropagation();
      startDrag({
        kind: "resize",
        edge,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        origin,
        moved: false,
        captureTarget: event.currentTarget,
      });
    },
    [startDrag],
  );

  const activeTitle = activeId ? resolveNoteTitle(activeId, activeNote?.title) : t`Notes`;
  const windowMount = useNoteWindow(
    windowed && projectId ? `flow-notes-${projectId}` : null,
    activeTitle,
    () => popout?.setMode("floating"),
  );
  const registerWindow = popout?.registerWindow;
  useEffect(() => {
    if (!registerWindow) return;
    registerWindow(windowMount?.ownerDocument.defaultView ?? null);
    return () => registerWindow(null);
  }, [registerWindow, windowMount]);

  const tabs = popout ? (
    <NotePopoutTabStrip
      notes={popout.notes}
      activeId={activeId}
      activeDraftSurface={paint.draft !== null ? "review" : "page"}
      panelWidth={windowed ? 0 : (effectiveGeometry?.width ?? 0)}
      resolveTitle={resolveNoteTitle}
      onSelectHome={popout.selectHome}
      onSelect={popout.selectNote}
      onClose={handleCloseNote}
    />
  ) : null;

  const actions = (
    <div data-note-popout-actions className="flex shrink-0 items-center gap-0.5 px-1">
      {windowed ? (
        <IconButton label={t`Back into the app`} onClick={() => popout?.setMode("floating")}>
          <PictureInPicture2 aria-hidden />
        </IconButton>
      ) : (
        <>
          <IconButton label={t`Minimize notes`} onClick={() => popout?.setMode("minimized")}>
            <Minus aria-hidden />
          </IconButton>
          <IconButton label={t`Open in window`} onClick={() => popout?.setMode("window")}>
            <AppWindow aria-hidden />
          </IconButton>
        </>
      )}
      {activeId ? (
        <IconButton label={t`Open in editor`} onClick={handleOpenInEditor}>
          <Maximize2 aria-hidden />
        </IconButton>
      ) : null}
      <IconButton label={t`Close notes`} onClick={handleCloseAll}>
        <X aria-hidden />
      </IconButton>
    </div>
  );

  const body = (
    <div className="page-sheet relative flex min-h-0 flex-1 flex-col rounded-none border-x-0">
      {activeId === null ? (
        <NotePopoutHome projectId={projectId} visibleDocumentId={visibleDocumentId} />
      ) : activeDocument ? (
        <>
          {activeNoteInfo ? (
            <div
              data-note-popout-location
              className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-1 text-[11px]"
            >
              <span className="min-w-0 truncate text-muted-foreground/75">
                {activeNoteInfo.folder || t`Space`}
              </span>
              {activeNoteInfo.forDocs.length === 0 ? (
                <span data-note-popout-association className="shrink-0 text-muted-foreground/75">
                  {t`Not linked`}
                </span>
              ) : activeNoteInfo.forDocs.length === 1 ? (
                <button
                  type="button"
                  data-note-popout-association
                  onClick={() => {
                    const target = activeNoteInfo.forDocs[0];
                    if (!target) return;
                    void openInEditor({
                      documentId: target.documentId,
                      to: "editor",
                      ...(visiblePage?.draftId ? { draftId: visiblePage.draftId } : {}),
                    });
                  }}
                  className="focus-ring interactive inline-flex h-6 max-w-[65%] shrink-0 cursor-pointer items-center rounded-md px-1.5 font-medium text-muted-foreground hover:text-foreground"
                >
                  <span className="truncate">{t`Linked in ${activeNoteInfo.forDocs[0]?.name}`}</span>
                </button>
              ) : (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      data-note-popout-association
                      className="focus-ring interactive inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 font-medium text-muted-foreground hover:text-foreground"
                    >
                      <span>{t`Linked in ${activeNoteInfo.forDocs.length} docs`}</span>
                      <ChevronDown className="size-3" aria-hidden />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-52">
                    {activeNoteInfo.forDocs.map((doc) => (
                      <DropdownMenuItem
                        key={doc.documentId}
                        onSelect={() => {
                          void openInEditor({
                            documentId: doc.documentId,
                            to: "editor",
                            ...(visiblePage?.draftId ? { draftId: visiblePage.draftId } : {}),
                          });
                        }}
                      >
                        <span className="min-w-0 flex-1 truncate">{doc.name}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          ) : null}
          <div className="relative min-h-0 flex-1">
            <DocumentHost
              key={activeDocument.documentId}
              projectId={projectId}
              document={activeDocument}
              place="popout"
              visible
              presentation="desktop"
              editorWorkId={editorWorkId}
            />
          </div>
        </>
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
    windowed && windowMount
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
      {mode === "floating" && effectiveGeometry ? (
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
  onSelectHome,
  onSelect,
  onClose,
}: {
  notes: readonly PopoutNote[];
  activeId: string | null;
  activeDraftSurface: "page" | "review";
  panelWidth: number;
  resolveTitle: (documentId: string, fallback?: string) => string;
  onSelectHome: () => void;
  onSelect: (documentId: string) => void;
  onClose: (documentId: string) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const more = useScrollEdges(stripRef);
  const hasOverflow = more.start || more.end;
  const homeActive = activeId === null;

  useLayoutEffect(() => {
    stripRef.current
      ?.querySelector<HTMLElement>("[data-active-tab]")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId, notes.length, hasOverflow, panelWidth]);

  return (
    <div className="flex h-full min-w-0 flex-1 items-stretch">
      <BandIconButton
        label={t`Notes home`}
        active={homeActive}
        data-note-popout-home
        onClick={onSelectHome}
      >
        <Home aria-hidden />
      </BandIconButton>
      <div
        ref={stripRef}
        role="tablist"
        aria-label={t`Open notes`}
        onKeyDown={moveAlongStrip}
        onWheel={scrollStripWithWheel}
        data-more-start={more.start || undefined}
        data-more-end={more.end || undefined}
        className={cn(tabStripScrollerClass, "flex-1 [--scroll-fade:1rem]")}
      >
        {notes.map((note, index) => {
          const isActive = note.documentId === activeId;
          const title = resolveTitle(note.documentId, note.title);
          const previousActive =
            index === 0 ? homeActive : notes[index - 1]?.documentId === activeId;
          return (
            <TabChipFrame
              key={note.documentId}
              active={isActive}
              surface={isActive ? activeDraftSurface : "page"}
              divider={!isActive && !previousActive}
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
        <div data-note-popout-actions className="flex shrink-0 items-stretch">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <BandIconButton label={t`All open notes`}>
                <ChevronDown aria-hidden />
              </BandIconButton>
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
