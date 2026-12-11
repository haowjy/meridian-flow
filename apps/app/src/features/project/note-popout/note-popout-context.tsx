import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react";

export type PopoutNote = {
  documentId: string;
  title?: string;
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
/** First open sits at the window's right edge, over the side panel, clear of the tab row. */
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

export function defaultGeometry(bounds: ContainerBounds): NotePopoutGeometry {
  const width = NOTE_POPOUT_DEFAULT_WIDTH;
  const height = NOTE_POPOUT_DEFAULT_HEIGHT;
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

export type NotePopoutContextValue = {
  hostDocumentId: string;
  notes: readonly PopoutNote[];
  activeId: string | null;
  openNote: (note: PopoutNote) => void;
  selectNote: (documentId: string) => void;
  closeNote: (documentId: string) => void;
  closeAll: () => void;
};

const NotePopoutContext = createContext<NotePopoutContextValue | null>(null);

export function NotePopoutProvider({
  hostDocumentId,
  children,
}: {
  hostDocumentId: string;
  children: ReactNode;
}) {
  const [notes, setNotes] = useState<readonly PopoutNote[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);

  const openNote = useCallback((note: PopoutNote) => {
    setNotes((current) => {
      const exists = current.some((item) => item.documentId === note.documentId);
      if (exists) {
        return note.title
          ? current.map((item) =>
              item.documentId === note.documentId && !item.title
                ? { ...item, title: note.title }
                : item,
            )
          : current;
      }
      return [...current, note];
    });
    setActiveId(note.documentId);
  }, []);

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
    setNotes([]);
    setActiveId(null);
  }, []);

  const value = useMemo<NotePopoutContextValue>(
    () => ({
      hostDocumentId,
      notes,
      activeId,
      openNote,
      selectNote,
      closeNote,
      closeAll,
    }),
    [hostDocumentId, notes, activeId, openNote, selectNote, closeNote, closeAll],
  );

  return <NotePopoutContext.Provider value={value}>{children}</NotePopoutContext.Provider>;
}

export function NotePopoutExternalProvider({
  value,
  children,
}: {
  value: NotePopoutContextValue;
  children: ReactNode;
}) {
  return <NotePopoutContext.Provider value={value}>{children}</NotePopoutContext.Provider>;
}

export function useOptionalNotePopout(): NotePopoutContextValue | null {
  return useContext(NotePopoutContext);
}
