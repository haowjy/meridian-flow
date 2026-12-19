import { classifyDocumentKind } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo } from "react";
import { documentTabKey } from "@/client/project-shell/main-tabs";
import type { InternalLinkNavigator } from "@/core/editor/links";
import { getLinkAnswerCache, getLinkSurface } from "@/core/editor/links/editor";
import {
  type FollowReporter,
  type LinkableDocumentIndex,
  type LinkDestination,
  type LinkResolutionScope,
  useLinkFollower,
} from "@/features/links";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import {
  openRequestFromLink,
  useOpenInEditor,
  useProjectDocumentNavigationProjectId,
} from "@/features/project/context/open-project-document";
import { useOptionalOpenProjectFolder } from "@/features/project/side/document-slot";

import { useEditorScope } from "../../editor-scope";

export function useEditorLinkDestination(): LinkDestination {
  const { projectId, documentId, workId, draftId, mountAlias, holderUri } = useEditorScope();
  const consumingProject = useProjectDocumentNavigationProjectId();
  const openInEditor = useOpenInEditor((mountAlias ? consumingProject : projectId) ?? undefined);
  const opener = documentId ? documentTabKey(documentId) : undefined;
  const fromDocumentId =
    holderUri && classifyDocumentKind(holderUri) === "note" ? undefined : (documentId ?? undefined);
  return useCallback<LinkDestination>(
    (document) =>
      openInEditor(
        openRequestFromLink(document, {
          workId,
          draftId,
          mountAlias,
          opener,
          fromDocumentId,
        }),
      ),
    [openInEditor, workId, draftId, mountAlias, opener, fromDocumentId],
  );
}

export function ProjectLinkRuntime({
  editor,
  documentId,
  baseUri,
  index,
  active,
}: {
  editor: Editor | null;
  documentId: string;
  baseUri: string | null;
  index: LinkableDocumentIndex;
  active: boolean;
}) {
  const { projectId, workId, rootThreadId, draftId } = useEditorScope();
  const resolution = useMemo(() => getLinkAnswerCache(editor), [editor]);
  const surface = useMemo(() => getLinkSurface(editor), [editor]);
  const open = useEditorLinkDestination();
  const openFolder = useOptionalOpenProjectFolder();
  const startDrag = useReferenceDragStart();

  const scope = useMemo<LinkResolutionScope | "pending" | null>(
    () =>
      !active || !projectId
        ? null
        : workId
          ? {
              projectId,
              workId,
              draftId: draftId ?? null,
              rootThreadId,
              baseUri,
              holderDocumentId: documentId,
            }
          : "pending",
    [active, baseUri, documentId, draftId, projectId, rootThreadId, workId],
  );
  const reporter = useMemo<FollowReporter>(
    () => ({
      report: (outcome) => surface?.reportFollow(outcome),
      clear: () => surface?.clearFollow(),
    }),
    [surface],
  );
  const follower = useLinkFollower({
    scope,
    index,
    resolution,
    open,
    openFolder,
    reporter,
    active,
  });

  useEffect(() => {
    if (!active || !surface || !projectId) return;
    const navigate: InternalLinkNavigator = ({ target, ref, background }) => {
      follower.follow(target, ref, background ? { background: true } : undefined);
    };
    const unregisterNavigator = surface.registerNavigator(navigate);
    const unregisterDragSource = startDrag
      ? surface.registerDragSource(({ entry, name, uri, event }) =>
          startDrag(event, {
            ref: entry,
            name,
            uri,
            kind: entry.kind === "folder" ? "folder" : "document",
          }),
        )
      : () => {};
    const unregisterHandlers = surface.registerFollowHandlers({
      dismiss: follower.dismiss,
      retry: follower.retry,
    });
    return () => {
      unregisterNavigator();
      unregisterDragSource();
      unregisterHandlers();
    };
  }, [active, follower, projectId, startDrag, surface]);

  return null;
}
