import { createContext, useContext } from "react";

export type EditorCommentActions = {
  canComment: boolean;
  canAttachNote: boolean;
  openCommentComposer: () => void;
  attachNote: () => void;
};

const EditorCommentActionsContext = createContext<EditorCommentActions | null>(null);

export const EditorCommentActionsProvider = EditorCommentActionsContext.Provider;

export function useEditorCommentActions(): EditorCommentActions | null {
  return useContext(EditorCommentActionsContext);
}
