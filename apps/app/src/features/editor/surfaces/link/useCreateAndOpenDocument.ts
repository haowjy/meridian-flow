import { documentTabKey } from "@/client/project-shell/main-tabs";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import { useEditorScope } from "@/features/editor/editor-scope";
import {
  type LinkCreationTarget,
  useCreateLinkedDocument,
} from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";

import { useEditorLinkDestination } from "./ProjectLinkRuntime";

export function useCreateAndOpenDocument(
  projectId: string | null | undefined,
  draftId: string | null | undefined,
) {
  const { documentId } = useEditorScope();
  const opener = documentId ? documentTabKey(documentId) : undefined;
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId ?? null);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create, trees } = useCreateLinkedDocument(projectId ?? null, version);

  const openMade = (target: LinkCreationTarget, made: { node: string; path: string }) => {
    void openCreated(
      {
        documentId: made.node,
        contextLocation: { scheme: target.scheme, path: made.path },
        documentName: target.name,
        opener,
      },
      async () => {
        await open({ documentId: made.node, focus: true });
      },
    );
  };

  const createAndOpen = (target: LinkCreationTarget) => {
    const made = create(target);
    if (!made) return null;
    openMade(target, made);
    return made;
  };

  return { create, openMade, createAndOpen, trees, version };
}
