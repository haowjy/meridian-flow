import { createContext, type ReactNode, useContext, useMemo } from "react";

export type EditorScope = {
  projectId: string | null;
  workId: string | null;
  draftId?: string | null;
  mountAlias?: string;
  rootThreadId?: string | null;
  /** The document this editor shows. */
  documentId?: string | null;
};

const NO_SCOPE: EditorScope = { projectId: null, workId: null };

const EditorScopeContext = createContext<EditorScope>(NO_SCOPE);

export function EditorScopeProvider({
  projectId,
  workId,
  draftId,
  rootThreadId,
  mountAlias,
  documentId,
  children,
}: {
  projectId?: string | null;
  workId?: string | null;
  draftId?: string | null;
  mountAlias?: string;
  rootThreadId?: string | null;
  documentId?: string | null;
  children: ReactNode;
}) {
  const scope = useMemo<EditorScope>(
    () => ({
      projectId: projectId ?? null,
      workId: workId ?? null,
      draftId: draftId ?? null,
      rootThreadId: rootThreadId ?? null,
      mountAlias,
      documentId: documentId ?? null,
    }),
    [projectId, workId, draftId, rootThreadId, mountAlias, documentId],
  );
  return <EditorScopeContext.Provider value={scope}>{children}</EditorScopeContext.Provider>;
}

export function useEditorScope(): EditorScope {
  return useContext(EditorScopeContext);
}
