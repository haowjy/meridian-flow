import { visibleMountedPath } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo } from "react";
import { contextRouteRequest } from "@/client/project-shell/project-route";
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
import { useLinkPlacement } from "@/features/project/review-launch";
import { useOpenContextRoute } from "@/features/project/routing/ProjectNavigationContext";
import {
  useOptionalOpenProjectFolder,
  useOptionalOpenSideDocument,
} from "@/features/project/side/SideView";

import { useEditorScope } from "../../editor-scope";

export function useEditorLinkDestination(): LinkDestination {
  const { projectId, workId, draftId, mountAlias } = useEditorScope();
  const consumingProject = useProjectDocumentNavigationProjectId();
  const openDocument = useOpenProjectDocument(
    (mountAlias ? consumingProject : projectId) ?? undefined,
  );
  const openRoute = useOpenContextRoute();
  const openSideDocument = useOptionalOpenSideDocument();
  const openLive = useCallback(
    async (
      document: LinkDocumentRef,
      placeBeside?: () => boolean,
    ): Promise<OpenDocumentOutcome> => {
      if (
        document.note &&
        openSideDocument &&
        !mountAlias &&
        !document.trashed &&
        !document.crossSpace
      ) {
        openSideDocument(document.documentId, workId ?? undefined);
        return { kind: "committed", documentId: document.documentId };
      }
      if (mountAlias && document.spacePath && openRoute) {
        const path = document.spacePath.replace(/^\/+/, "");
        if (!visibleMountedPath(path)) return { kind: "refused", reason: "gone" };
        const result = await openRoute(
          contextRouteRequest({
            scheme: "space",
            mountAlias,
            path,
            documentId: document.documentId,
          }),
        );
        if (result.kind === "applied")
          return { kind: "committed", documentId: document.documentId };
        if (result.kind === "failed") return { kind: "refused", reason: "lookup-failed" };
        return { kind: "cancelled" };
      }
      return openDocument({
        documentId: document.documentId,
        placeBeside,
        ...(document.trashed ? { trashed: true as const } : {}),
        ...(document.focus ? { focus: true as const } : {}),
        workId: workId ?? undefined,
      });
    },
    [mountAlias, openDocument, openRoute, openSideDocument, workId],
  );
  const place = useLinkPlacement(projectId, draftId ?? null);
  return useCallback<LinkDestination>(
    (document) => place(document, openLive, workId),
    [place, openLive, workId],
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
    const navigate: InternalLinkNavigator = ({ target, ref }) => {
      follower.follow(target, ref);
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
