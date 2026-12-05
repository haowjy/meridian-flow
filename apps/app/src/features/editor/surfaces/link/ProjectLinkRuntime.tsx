import { visibleMountedPath } from "@meridian/contracts/address";
import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useMemo } from "react";
import { documentTabKey } from "@/client/project-shell/main-tabs";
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
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";

import { useEditorScope } from "../../editor-scope";

export function useEditorLinkDestination(openerDocumentId?: string): LinkDestination {
  const { projectId, workId, draftId, mountAlias } = useEditorScope();
  const consumingProject = useProjectDocumentNavigationProjectId();
  const openDocument = useOpenProjectDocument(
    (mountAlias ? consumingProject : projectId) ?? undefined,
  );
  const openRoute = useOpenContextRoute();
  const openLive = useCallback(
    async (
      document: LinkDocumentRef,
      placeBeside?: () => boolean,
    ): Promise<OpenDocumentOutcome> => {
      const targetMountAlias =
        document.crossSpace && "alias" in document.crossSpace
          ? document.crossSpace.alias
          : mountAlias;
      const targetMountPath =
        document.crossSpace && "alias" in document.crossSpace
          ? document.crossSpace.path
          : document.spacePath;
      if (targetMountAlias && targetMountPath && openRoute) {
        const path = targetMountPath.replace(/^\/+/, "");
        if (!visibleMountedPath(path)) return { kind: "refused", reason: "gone" };
        const result = await openRoute(
          contextRouteRequest({
            scheme: "space",
            mountAlias: targetMountAlias,
            path,
            documentId: document.documentId,
          }),
          {
            ...(document.background ? { background: true as const } : {}),
            ...(document.opener ? { opener: document.opener } : {}),
          },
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
        ...(document.background ? { background: true as const } : {}),
        ...(document.opener ? { opener: document.opener } : {}),
        workId: workId ?? undefined,
      });
    },
    [mountAlias, openDocument, openRoute, workId],
  );
  const place = useLinkPlacement(projectId, draftId ?? null);
  const opener = openerDocumentId ? documentTabKey(openerDocumentId) : undefined;
  return useCallback<LinkDestination>(
    (document) => place(opener ? { ...document, opener } : document, openLive, workId),
    [place, openLive, workId, opener],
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
  const open = useEditorLinkDestination(documentId);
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
