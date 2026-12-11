import { createContext, type ReactNode, useContext, useMemo } from "react";

export type EditorScope = {
  projectId: string | null;
  documentId: string | null;
  workId: string | null;
  draftId?: string | null;
  mountAlias?: string;
  rootThreadId?: string | null;
  holderUri?: string | null;
};

const NO_SCOPE: EditorScope = { projectId: null, documentId: null, workId: null };

const EditorScopeContext = createContext<EditorScope>(NO_SCOPE);

export function EditorScopeProvider({
  projectId,
  documentId,
  workId,
  draftId,
  rootThreadId,
  mountAlias,
  holderUri,
  children,
}: {
  projectId?: string | null;
  documentId?: string | null;
  workId?: string | null;
  draftId?: string | null;
  mountAlias?: string;
  rootThreadId?: string | null;
  holderUri?: string | null;
  children: ReactNode;
}) {
  const scope = useMemo<EditorScope>(
    () => ({
      projectId: projectId ?? null,
      documentId: documentId ?? null,
      workId: workId ?? null,
      draftId: draftId ?? null,
      rootThreadId: rootThreadId ?? null,
      mountAlias,
      holderUri: holderUri ?? null,
    }),
    [projectId, documentId, workId, draftId, rootThreadId, mountAlias, holderUri],
  );
  return <EditorScopeContext.Provider value={scope}>{children}</EditorScopeContext.Provider>;
}

export function useEditorScope(): EditorScope {
  return useContext(EditorScopeContext);
}
