import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { escapeCssIdent } from "@/lib/css-selector";

export type SideNote = {
  documentId: string;
  title?: string;
};

export type SideNotesContextValue = {
  enabled: boolean;
  hostDocumentId: string | null;
  notes: readonly SideNote[];
  selectedId: string | null;
  openNote: (note: SideNote) => void;
  selectNote: (documentId: string) => void;
  selectChat: () => void;
  closeNote: (documentId: string) => void;
};

export const SideNotesContext = createContext<SideNotesContextValue | null>(null);

export function focusHostChapter(hostDocumentId: string): void {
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

export function useSideNotesController({
  projectId,
  enabled,
  hostDocumentId,
  onRevealSide,
}: {
  projectId: string;
  enabled: boolean;
  hostDocumentId: string | null;
  onRevealSide: () => void;
}): SideNotesContextValue {
  const [notes, setNotes] = useState<SideNote[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const revealRef = useRef(onRevealSide);
  revealRef.current = onRevealSide;

  useEffect(() => {
    setNotes([]);
    setSelectedId(null);
  }, [projectId]);

  const openNote = useCallback((note: SideNote) => {
    setNotes((prev) => {
      const idx = prev.findIndex((item) => item.documentId === note.documentId);
      if (idx >= 0) {
        if (note.title && prev[idx]?.title !== note.title) {
          const next = [...prev];
          next[idx] = { ...prev[idx], title: note.title };
          return next;
        }
        return prev;
      }
      return [...prev, note];
    });
    setSelectedId(note.documentId);
    revealRef.current();
  }, []);

  const selectNote = useCallback((documentId: string) => {
    setSelectedId(documentId);
  }, []);

  const selectChat = useCallback(() => {
    setSelectedId(null);
  }, []);

  const closeNote = useCallback((documentId: string) => {
    setNotes((prev) => {
      const idx = prev.findIndex((item) => item.documentId === documentId);
      if (idx < 0) return prev;
      const next = prev.filter((item) => item.documentId !== documentId);
      setSelectedId((current) => {
        if (current !== documentId) return current;
        return next[idx]?.documentId ?? next[idx - 1]?.documentId ?? null;
      });
      return next;
    });
  }, []);

  return useMemo(
    () => ({
      enabled,
      hostDocumentId,
      notes,
      selectedId,
      openNote,
      selectNote,
      selectChat,
      closeNote,
    }),
    [enabled, hostDocumentId, notes, selectedId, openNote, selectNote, selectChat, closeNote],
  );
}

export function useOptionalSideNotes(): SideNotesContextValue | null {
  return useContext(SideNotesContext);
}
