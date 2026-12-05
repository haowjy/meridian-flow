import { createContext, useContext } from "react";
import type { LinkDraft } from "@/core/editor/links";
import type { NoteFolderLocation } from "./selection-range";

export type NotePickerRequest = {
  draft: LinkDraft;
  at: { x: number; y: number };
  folder: NoteFolderLocation;
};

export type EditorCommentActions = {
  canComment: boolean;
  canAttachNote: boolean;
  openCommentComposer: () => void;
  attachNote: () => void;
  notePicker: NotePickerRequest | null;
  closeNotePicker: () => void;
};

const EditorCommentActionsContext = createContext<EditorCommentActions | null>(null);

export const EditorCommentActionsProvider = EditorCommentActionsContext.Provider;

export function useEditorCommentActions(): EditorCommentActions | null {
  return useContext(EditorCommentActionsContext);
}
