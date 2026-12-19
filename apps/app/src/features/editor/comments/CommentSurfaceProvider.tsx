import { resolveDocumentHref } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import type { DocumentReference } from "@/core/completion";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { createLinkAnswerCache, createLinkRequester } from "@/core/editor/links";
import {
  type LinkableDocumentIndex,
  LinkFollowDialog,
  type LinkResolutionScope,
  useFollowOutcomeState,
  useLinkFollower,
} from "@/features/links";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import { FolderMenuContext, type FolderMenuHost } from "@/features/project/context/FolderMenu";
import { useOptionalOpenProjectFolder } from "@/features/project/side/document-slot";
import {
  type TranscriptLinkNavigation,
  TranscriptLinkNavigationContext,
} from "@/rich-content/TranscriptReference";
import { useEditorScope } from "../editor-scope";
import { useEditorLinkDestination } from "../surfaces/link";

export type CommentComposerRuntime = {
  referenceCatalog: ReferenceBrowserCatalog | null;
  onOpenReference?: (reference: { documentId: string; uri: string }) => void;
};

const CommentComposerRuntimeContext = createContext<CommentComposerRuntime>({
  referenceCatalog: null,
});

export function useCommentComposerRuntime(): CommentComposerRuntime {
  return useContext(CommentComposerRuntimeContext);
}

/**
 * What comment cards and comment boxes need from the editor: the Space reference catalog for
 * `@`, and link following for comment bodies rendered as Markdown. A comment's relative links are
 * written from its file in the chapter's `.comments/` folder, so they resolve from there,
 * not from the chapter (whose links the editor's own resolver answers). The scope names no
 * holder document: the server would pin the base to that document and resolve from the chapter.
 */
export function CommentSurfaceProvider({
  holderUri,
  index,
  referenceCatalog = null,
  active,
  children,
}: {
  holderUri: string | null;
  index: LinkableDocumentIndex;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  active: boolean;
  children: ReactNode;
}) {
  const { projectId, workId, draftId, rootThreadId } = useEditorScope();
  const baseUri = useMemo(
    () =>
      holderUri
        ? (resolveDocumentHref(`${COMMENT_FOLDER}/comment.md`, holderUri)?.uri ?? null)
        : null,
    [holderUri],
  );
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
            }
          : "pending",
    [active, baseUri, draftId, projectId, rootThreadId, workId],
  );
  const open = useEditorLinkDestination();
  const openFolder = useOptionalOpenProjectFolder();
  const startDrag = useReferenceDragStart();
  const { outcome, reporter } = useFollowOutcomeState();
  const [resolution] = useState(createLinkAnswerCache);
  const [requester] = useState(() => createLinkRequester(resolution));
  const follower = useLinkFollower({
    scope,
    index,
    resolution,
    active,
    open,
    openFolder,
    reporter,
  });

  const navigation = useMemo<TranscriptLinkNavigation>(
    () => ({
      follow: (target, options) =>
        follower.follow(target, null, options?.background ? { background: true } : undefined),
      openFolder,
      canFollow: follower.canFollow,
      resolution,
      watch: requester.watch,
      startDrag: startDrag ?? undefined,
    }),
    [follower, openFolder, requester, resolution, startDrag],
  );

  const composerRuntime = useMemo<CommentComposerRuntime>(
    () => ({
      referenceCatalog,
      onOpenReference: (reference) => {
        void open({ documentId: reference.documentId });
      },
    }),
    [open, referenceCatalog],
  );

  const folders = useMemo<FolderMenuHost | null>(
    () =>
      projectId
        ? {
            projectId,
            openDocument: (id) => {
              void open({ documentId: id });
            },
          }
        : null,
    [open, projectId],
  );

  return (
    <CommentComposerRuntimeContext.Provider value={composerRuntime}>
      <FolderMenuContext.Provider value={folders}>
        <TranscriptLinkNavigationContext.Provider value={navigation}>
          {children}
          <LinkFollowDialog
            outcome={outcome}
            projectId={projectId ?? null}
            scratchWorkId={workId}
            scratchRootThreadId={rootThreadId}
            onClose={follower.dismiss}
            onRetry={follower.retry}
            onOpen={(document) => open(document)}
          />
        </TranscriptLinkNavigationContext.Provider>
      </FolderMenuContext.Provider>
    </CommentComposerRuntimeContext.Provider>
  );
}
