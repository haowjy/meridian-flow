import { createContext, useContext } from "react";

export type EditorCommentActions = {
  canComment: boolean;
  openCommentComposer: () => void;
};

const EditorCommentActionsContext = createContext<EditorCommentActions | null>(null);

export const EditorCommentActionsProvider = EditorCommentActionsContext.Provider;

export function useEditorCommentActions(): EditorCommentActions | null {
  return useContext(EditorCommentActionsContext);
}
