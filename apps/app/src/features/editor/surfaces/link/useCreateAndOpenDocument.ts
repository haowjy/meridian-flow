import { documentTabKey } from "@/client/project-shell/main-tabs";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import { useEditorScope } from "@/features/editor/editor-scope";
import {
  type CreatedLinkedDocument,
  type LinkCreationTarget,
  type ScratchLinkOwner,
  useCreateLinkedDocument,
} from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";

import { useEditorLinkDestination } from "./ProjectLinkRuntime";

export function useCreateAndOpenDocument(scratchOwner?: ScratchLinkOwner) {
  const { projectId, workId, draftId, documentId, rootThreadId } = useEditorScope();
  const opener = documentId ? documentTabKey(documentId) : undefined;
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId ?? null);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create, trees, hasScratchTarget } = useCreateLinkedDocument(projectId ?? null, {
    version,
    scratch: { workId, rootThreadId, owner: scratchOwner },
  });

  const openMade = (target: LinkCreationTarget, made: CreatedLinkedDocument) => {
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

  return { create, openMade, createAndOpen, trees, hasScratchTarget };
}
