import { resolveDocumentHref } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import { type ReactNode, useMemo, useState } from "react";
import { createLinkAnswerCache, createLinkRequester } from "@/core/editor/links";
import {
  type LinkableDocumentIndex,
  LinkFollowDialog,
  type LinkResolutionScope,
  useFollowOutcomeState,
  useLinkFollower,
} from "@/features/links";
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";
import {
  type TranscriptLinkNavigation,
  TranscriptLinkNavigationContext,
} from "@/rich-content/TranscriptReference";
import { useEditorScope } from "../editor-scope";
import { useEditorLinkDestination } from "../surfaces/link";

/**
 * Link following for comment bodies rendered as Markdown. A comment's relative links are
 * written from its file in the chapter's `.comments/` folder, so they resolve from there,
 * not from the chapter (whose links the editor's own resolver answers). The scope names no
 * holder document: the server would pin the base to that document and resolve from the chapter.
 */
export function CommentLinkProvider({
  documentId,
  holderUri,
  index,
  active,
  children,
}: {
  documentId: string;
  holderUri: string | null;
  index: LinkableDocumentIndex;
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
  const open = useEditorLinkDestination(documentId);
  const openFolder = useOptionalOpenProjectFolder();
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
    }),
    [follower, openFolder, requester, resolution],
  );

  return (
    <TranscriptLinkNavigationContext.Provider value={navigation}>
      {children}
      <LinkFollowDialog
        outcome={outcome}
        projectId={projectId ?? null}
        onClose={follower.dismiss}
        onRetry={follower.retry}
        onOpen={(document) => open(document)}
      />
    </TranscriptLinkNavigationContext.Provider>
  );
}
