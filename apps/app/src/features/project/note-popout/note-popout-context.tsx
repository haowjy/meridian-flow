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

export type ActivePageNotes = {
  pageId: string;
  holderUri: string | null;
  draftId: string | null;
  editor: Editor;
  references: readonly ChapterReferenceItem[];
};

const MAX_RECENT_NOTES = 10;

export type PopoutNote = {
  documentId: string;
  title?: string;
  /** The chapter the note was opened from; focus returns there when the popout closes. */
  from?: string;
  /** Pre-resolved descriptor for mounted-Space or draft-only notes not in the live tree. */
  document?: OpenDocument;
};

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

export type NotePopoutContextValue = {
  open: boolean;
  returnTo: string | null;
  notes: readonly PopoutNote[];
  /** Active note document id, or `null` when the popout is showing its home tab. */
  activeId: string | null;
  /** Recently opened notes in this session, newest first. */
  recentNotes: readonly PopoutNote[];
  /** Live page snapshots registered by active editors, keyed by page document id. */
  pages: Readonly<Record<string, ActivePageNotes>>;
  registerPage: (page: ActivePageNotes) => () => void;
  /** The last note opened from each page, by page document id; the page's pill names it. */
  lastFromPage: Readonly<Record<string, PopoutNote>>;
  /** Collapsed into a status pill; opening a note or home shows it again. */
  minimized: boolean;
  setMinimized: (minimized: boolean) => void;
  /** Un-minimizes the popout and brings its window forward when it has one. */
  show: () => void;
  /** The notes window, while the popout is detached into one; `show` and `openNote` focus it. */
  registerWindow: (window: Window | null) => void;
  openHome: () => void;
  selectHome: () => void;
  openNote: (note: PopoutNote) => void;
  selectNote: (documentId: string) => void;
  closeNote: (documentId: string) => void;
  closeAll: () => void;
};

const NotePopoutContext = createContext<NotePopoutContextValue | null>(null);

export function NotePopoutProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [notes, setNotes] = useState<readonly PopoutNote[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [recentNotes, setRecentNotes] = useState<readonly PopoutNote[]>([]);
  const [pages, setPages] = useState<Readonly<Record<string, ActivePageNotes>>>({});
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const [lastFromPage, setLastFromPage] = useState<Readonly<Record<string, PopoutNote>>>({});
  const windowRef = useRef<Window | null>(null);

  const registerWindow = useCallback((window: Window | null) => {
    windowRef.current = window;
  }, []);

  const registerPage = useCallback((page: ActivePageNotes) => {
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

  const show = useCallback(() => {
    setMinimized(false);
    windowRef.current?.focus();
  }, []);

  const openHome = useCallback(() => {
    setOpen(true);
    setActiveId(null);
    show();
  }, [show]);

  const selectHome = useCallback(() => {
    setActiveId(null);
  }, []);

  const openNote = useCallback(
    (note: PopoutNote) => {
      const from = note.from;
      if (from) {
        setReturnTo(from);
        setLastFromPage((current) => ({ ...current, [from]: note }));
      }
      setOpen(true);
      show();
      setNotes((current) => {
        const exists = current.some((item) => item.documentId === note.documentId);
        if (exists) {
          return current.map((item) =>
            item.documentId === note.documentId
              ? {
                  ...item,
                  title: item.title ?? note.title,
                  document: note.document ?? item.document,
                }
              : item,
          );
        }
        return [...current, note];
      });
      setRecentNotes((current) => {
        const existing = current.find((item) => item.documentId === note.documentId);
        const merged: PopoutNote = existing
          ? {
              ...existing,
              title: note.title ?? existing.title,
              document: note.document ?? existing.document,
            }
          : note;
        return [merged, ...current.filter((item) => item.documentId !== note.documentId)].slice(
          0,
          MAX_RECENT_NOTES,
        );
      });
      setActiveId(note.documentId);
    },
    [show],
  );

  const selectNote = useCallback((documentId: string) => {
    setActiveId(documentId);
  }, []);

  const closeNote = useCallback((documentId: string) => {
    setNotes((current) => {
      const index = current.findIndex((item) => item.documentId === documentId);
      if (index === -1) return current;
      const next = current.filter((item) => item.documentId !== documentId);
      setActiveId((showing) => {
        if (showing !== documentId) return showing;
        const neighbor = next[index] ?? next[index - 1] ?? null;
        return neighbor?.documentId ?? null;
      });
      return next;
    });
  }, []);

  const closeAll = useCallback(() => {
    setOpen(false);
    setNotes([]);
    setActiveId(null);
    setMinimized(false);
  }, []);

  const value = useMemo<NotePopoutContextValue>(
    () => ({
      open,
      returnTo,
      notes,
      activeId,
      recentNotes,
      pages,
      registerPage,
      lastFromPage,
      minimized,
      setMinimized,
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
      open,
      returnTo,
      notes,
      activeId,
      recentNotes,
      pages,
      registerPage,
      lastFromPage,
      minimized,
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

  return <NotePopoutContext.Provider value={value}>{children}</NotePopoutContext.Provider>;
}

export function useOptionalNotePopout(): NotePopoutContextValue | null {
  return useContext(NotePopoutContext);
}
