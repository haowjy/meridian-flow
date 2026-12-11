import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo } from "react";
import { documentTabKey } from "@/client/project-shell/main-tabs";
import type { OpenDocumentOutcome } from "@/client/stores";
import {
  getLinkAnswerCache,
  getLinkSurface,
  type InternalLinkNavigator,
} from "@/core/editor/links";
import {
  type FollowReporter,
  type LinkableDocumentIndex,
  type LinkDestination,
  type LinkDocumentRef,
  type LinkResolutionScope,
  useLinkFollower,
} from "@/features/links";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import {
  useOpenProjectDocument,
  useProjectDocumentNavigationProjectId,
} from "@/features/project/context/open-project-document";
import { useOptionalNotePopout } from "@/features/project/note-popout/note-popout-context";
import { useLinkPlacement } from "@/features/project/review-launch";
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";

import { useEditorScope } from "../../editor-scope";

export function useEditorLinkDestination(onOpenInPopout?: () => void): LinkDestination {
  const { projectId, documentId, workId, draftId, mountAlias } = useEditorScope();
  const consumingProject = useProjectDocumentNavigationProjectId();
  const openDocument = useOpenProjectDocument(
    (mountAlias ? consumingProject : projectId) ?? undefined,
  );
  const openLive = useCallback(
    (document: LinkDocumentRef, placeBeside?: () => boolean): Promise<OpenDocumentOutcome> =>
      openDocument({
        documentId: document.documentId,
        placeBeside,
        ...(document.trashed ? { trashed: true as const } : {}),
        ...(document.focus ? { focus: true as const } : {}),
        ...(document.background ? { background: true as const } : {}),
        ...(document.opener ? { opener: document.opener } : {}),
        workId: workId ?? undefined,
      }),
    [openDocument, workId],
  );
  const place = useLinkPlacement(projectId, draftId ?? null, mountAlias);
  const notePopout = useOptionalNotePopout();
  const opener = documentId ? documentTabKey(documentId) : undefined;
  return useCallback<LinkDestination>(
    (document) => {
      if (
        notePopout &&
        document.isNote &&
        !document.background &&
        !document.trashed &&
        !document.crossSpace
      ) {
        onOpenInPopout?.();
        notePopout.openNote({
          documentId: document.documentId,
          title: document.title ?? document.review?.documentName,
          ...(documentId ? { from: documentId } : {}),
        });
        return Promise.resolve({ kind: "committed", documentId: document.documentId });
      }
      return place(opener ? { ...document, opener } : document, openLive, workId);
    },
    [notePopout, onOpenInPopout, place, openLive, workId, opener, documentId],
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
  const clearHint = useCallback(() => surface?.showHint(null), [surface]);
  const open = useEditorLinkDestination(clearHint);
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
      ? surface.registerDragSource(({ entry, name, event }) =>
          startDrag(event, { ref: entry, name }),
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
