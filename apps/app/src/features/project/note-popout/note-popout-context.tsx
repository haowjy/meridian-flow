import type { Editor } from "@tiptap/core";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import type { OpenDocument } from "@/client/stores";
import type { ChapterReferenceItem } from "@/features/editor/references/useChapterReferences";

export type NoteReference = ChapterReferenceItem & {
  kind: "note";
  documentId: string;
};

export type ActivePageNotes = {
  pageId: string;
  holderUri: string | null;
  draftId: string | null;
  editor: Editor;
  references: readonly NoteReference[];
};

export type PopoutNote = {
  documentId: string;
  title?: string;
  /** The chapter the note was opened from; focus returns there when the popout closes. */
  from?: string;
  /** Pre-resolved descriptor for mounted-Space or draft-only notes not in the live tree. */
  document?: OpenDocument;
};

export type NotePopoutMode = "closed" | "floating" | "minimized" | "window";

export type NotePopoutGeometry = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type ContainerBounds = {
  width: number;
  height: number;
};

export const NOTE_POPOUT_DEFAULT_WIDTH = 380;
export const NOTE_POPOUT_DEFAULT_HEIGHT = 460;
export const NOTE_POPOUT_MIN_WIDTH = 280;
export const NOTE_POPOUT_MIN_HEIGHT = 240;
export const NOTE_POPOUT_INSET = 12;
/** Clear of the tab row. */
const NOTE_POPOUT_DEFAULT_TOP = 48;
const MAX_RECENT_NOTES = 10;

function storageKeyFor(accountId: string | null): string {
  return accountId ? `meridian:note-popout-geometry:${accountId}` : "meridian:note-popout-geometry";
}

export function loadStoredGeometry(accountId: string | null): NotePopoutGeometry | null {
  try {
    const raw = window.localStorage.getItem(storageKeyFor(accountId));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    const { x, y, width, height } = parsed as Record<string, unknown>;
    if (
      typeof x !== "number" ||
      typeof y !== "number" ||
      typeof width !== "number" ||
      typeof height !== "number" ||
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height)
    ) {
      return null;
    }
    return { x, y, width, height };
  } catch {
    return null;
  }
}

export function saveStoredGeometry(accountId: string | null, geometry: NotePopoutGeometry): void {
  try {
    window.localStorage.setItem(storageKeyFor(accountId), JSON.stringify(geometry));
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function clampGeometry(
  geometry: NotePopoutGeometry,
  bounds: ContainerBounds,
): NotePopoutGeometry {
  if (bounds.width <= 0 || bounds.height <= 0) return geometry;
  const maxWidth = Math.max(160, bounds.width - NOTE_POPOUT_INSET * 2);
  const maxHeight = Math.max(160, bounds.height - NOTE_POPOUT_INSET * 2);
  const minWidth = Math.min(NOTE_POPOUT_MIN_WIDTH, maxWidth);
  const minHeight = Math.min(NOTE_POPOUT_MIN_HEIGHT, maxHeight);
  const width = Math.round(Math.max(minWidth, Math.min(geometry.width, maxWidth)));
  const height = Math.round(Math.max(minHeight, Math.min(geometry.height, maxHeight)));
  const maxX = Math.max(NOTE_POPOUT_INSET, bounds.width - width - NOTE_POPOUT_INSET);
  const maxY = Math.max(NOTE_POPOUT_INSET, bounds.height - height - NOTE_POPOUT_INSET);
  const x = Math.round(Math.max(NOTE_POPOUT_INSET, Math.min(geometry.x, maxX)));
  const y = Math.round(Math.max(NOTE_POPOUT_INSET, Math.min(geometry.y, maxY)));
  return { x, y, width, height };
}

/** Beside the source chapter on its roomier side; with no source, the window's right edge. */
export function defaultGeometry(
  bounds: ContainerBounds,
  source: { left: number; right: number } | null,
): NotePopoutGeometry {
  const height = NOTE_POPOUT_DEFAULT_HEIGHT;
  if (!source) {
    const width = NOTE_POPOUT_DEFAULT_WIDTH;
    return clampGeometry(
      {
        x: bounds.width - width - NOTE_POPOUT_INSET,
        y: NOTE_POPOUT_DEFAULT_TOP,
        width,
        height,
      },
      bounds,
    );
  }

  const placeLeft = source.left > bounds.width - source.right;
  const room = placeLeft
    ? source.left - NOTE_POPOUT_INSET * 2
    : bounds.width - source.right - NOTE_POPOUT_INSET * 2;
  const width = Math.max(NOTE_POPOUT_MIN_WIDTH, Math.min(NOTE_POPOUT_DEFAULT_WIDTH, room));
  const x = placeLeft ? source.left - NOTE_POPOUT_INSET - width : source.right + NOTE_POPOUT_INSET;

  return clampGeometry(
    {
      x,
      y: NOTE_POPOUT_DEFAULT_TOP,
      width,
      height,
    },
    bounds,
  );
}

type PopoutState = {
  mode: NotePopoutMode;
  openIds: readonly string[];
  /** Active note document id, or `null` when the popout is showing its home tab. */
  activeId: string | null;
  recentIds: readonly string[];
  /** Last note document id opened from each page; the page's pill names it. */
  lastFromPage: Readonly<Record<string, string>>;
  /** Single descriptor cache for every open, recent, or last-opened note. */
  known: Readonly<Record<string, PopoutNote>>;
  returnTo: string | null;
};

const INITIAL_STATE: PopoutState = {
  mode: "closed",
  openIds: [],
  activeId: null,
  recentIds: [],
  lastFromPage: {},
  known: {},
  returnTo: null,
};

function mergeNote(existing: PopoutNote | undefined, incoming: PopoutNote): PopoutNote {
  if (!existing) return incoming;
  return {
    documentId: incoming.documentId,
    title: incoming.title ?? existing.title,
    from: incoming.from ?? existing.from,
    document: incoming.document ?? existing.document,
  };
}

export type NotePopoutContextValue = {
  mode: NotePopoutMode;
  returnTo: string | null;
  notes: readonly PopoutNote[];
  /** Active note document id, or `null` when the popout is showing its home tab. */
  activeId: string | null;
  /** Recently opened notes in this session, newest first. */
  recentNotes: readonly PopoutNote[];
  /** Live page snapshots registered by active editors, keyed by page document id. */
  pages: Readonly<Record<string, ActivePageNotes>>;
  /** The last note opened from each page, by page document id; the page's pill names it. */
  lastFromPage: Readonly<Record<string, PopoutNote>>;
  setMode: (mode: NotePopoutMode) => void;
  /** Un-minimizes the popout and brings its window forward when detached. */
  show: () => void;
  /** The notes window, while detached; `show`, `openHome` and `openNote` focus it. */
  registerWindow: (window: Window | null) => void;
  openHome: () => void;
  selectHome: () => void;
  openNote: (note: PopoutNote) => void;
  selectNote: (documentId: string) => void;
  closeNote: (documentId: string) => void;
  closeAll: () => void;
};

type RegisterPageFn = (page: ActivePageNotes) => () => void;

const NotePopoutContext = createContext<NotePopoutContextValue | null>(null);
const NotePopoutRegisterContext = createContext<RegisterPageFn | null>(null);

export function NotePopoutProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<PopoutState>(INITIAL_STATE);
  const [pages, setPages] = useState<Readonly<Record<string, ActivePageNotes>>>({});
  const windowRef = useRef<Window | null>(null);

  const registerWindow = useCallback((window: Window | null) => {
    windowRef.current = window;
  }, []);

  const registerPage = useCallback<RegisterPageFn>((page) => {
    setPages((current) =>
      current[page.pageId] === page ? current : { ...current, [page.pageId]: page },
    );
    return () => {
      setPages((current) => {
        if (current[page.pageId] !== page) return current;
        const next = { ...current };
        delete next[page.pageId];
        return next;
      });
    };
  }, []);

  const setMode = useCallback((mode: NotePopoutMode) => {
    setState((current) => (current.mode === mode ? current : { ...current, mode }));
  }, []);

  const show = useCallback(() => {
    setState((current) => (current.mode === "window" ? current : { ...current, mode: "floating" }));
    windowRef.current?.focus();
  }, []);

  const openHome = useCallback(() => {
    setState((current) => ({
      ...current,
      mode: current.mode === "window" ? "window" : "floating",
      activeId: null,
    }));
    windowRef.current?.focus();
  }, []);

  const selectHome = useCallback(() => {
    setState((current) => (current.activeId === null ? current : { ...current, activeId: null }));
  }, []);

  const openNote = useCallback((note: PopoutNote) => {
    setState((current) => {
      const id = note.documentId;
      const merged = mergeNote(current.known[id], note);
      const openIds = current.openIds.includes(id) ? current.openIds : [...current.openIds, id];
      const recentIds = [id, ...current.recentIds.filter((item) => item !== id)].slice(
        0,
        MAX_RECENT_NOTES,
      );
      return {
        mode: current.mode === "window" ? "window" : "floating",
        openIds,
        activeId: id,
        recentIds,
        lastFromPage: note.from
          ? { ...current.lastFromPage, [note.from]: id }
          : current.lastFromPage,
        known: { ...current.known, [id]: merged },
        returnTo: note.from ?? current.returnTo,
      };
    });
    windowRef.current?.focus();
  }, []);

  const selectNote = useCallback((documentId: string) => {
    setState((current) =>
      current.activeId === documentId ? current : { ...current, activeId: documentId },
    );
  }, []);

  const closeNote = useCallback((documentId: string) => {
    setState((current) => {
      const index = current.openIds.indexOf(documentId);
      if (index === -1) return current;
      const openIds = current.openIds.filter((id) => id !== documentId);
      const activeId =
        current.activeId === documentId
          ? (openIds[index] ?? openIds[index - 1] ?? null)
          : current.activeId;
      return { ...current, openIds, activeId };
    });
  }, []);

  const closeAll = useCallback(() => {
    setState((current) => ({
      ...current,
      mode: "closed",
      openIds: [],
      activeId: null,
    }));
  }, []);

  const notes = useMemo<readonly PopoutNote[]>(
    () =>
      state.openIds
        .map((id) => state.known[id])
        .filter((item): item is PopoutNote => item !== undefined),
    [state.known, state.openIds],
  );

  const recentNotes = useMemo<readonly PopoutNote[]>(
    () =>
      state.recentIds
        .map((id) => state.known[id])
        .filter((item): item is PopoutNote => item !== undefined),
    [state.known, state.recentIds],
  );

  const lastFromPage = useMemo<Readonly<Record<string, PopoutNote>>>(() => {
    const out: Record<string, PopoutNote> = {};
    for (const [pageId, noteId] of Object.entries(state.lastFromPage)) {
      const note = state.known[noteId];
      if (note) out[pageId] = note;
    }
    return out;
  }, [state.known, state.lastFromPage]);

  const value = useMemo<NotePopoutContextValue>(
    () => ({
      mode: state.mode,
      returnTo: state.returnTo,
      notes,
      activeId: state.activeId,
      recentNotes,
      pages,
      lastFromPage,
      setMode,
      show,
      registerWindow,
      openHome,
      selectHome,
      openNote,
      selectNote,
      closeNote,
      closeAll,
    }),
    [
      state.mode,
      state.returnTo,
      state.activeId,
      notes,
      recentNotes,
      pages,
      lastFromPage,
      setMode,
      show,
      registerWindow,
      openHome,
      selectHome,
      openNote,
      selectNote,
      closeNote,
      closeAll,
    ],
  );

  return (
    <NotePopoutRegisterContext.Provider value={registerPage}>
      <NotePopoutContext.Provider value={value}>{children}</NotePopoutContext.Provider>
    </NotePopoutRegisterContext.Provider>
  );
}

export function useOptionalNotePopout(): NotePopoutContextValue | null {
  return useContext(NotePopoutContext);
}

/** Stable page-registration callback; does not subscribe the caller to popout state changes. */
export function useRegisterPageNotes(): RegisterPageFn | null {
  return useContext(NotePopoutRegisterContext);
}
