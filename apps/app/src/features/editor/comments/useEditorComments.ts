import { t } from "@lingui/core/macro";
import { documentRef } from "@meridian/contracts";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { RemoveCommentResult } from "@meridian/contracts/comments";
import { generateCommentSlug } from "@meridian/markup/comments";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { useDocumentComments, useRestoreComment } from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { commitLinkDraft, resolveLinkDraft } from "@/core/editor/links";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useEditorLinkDestination } from "../surfaces/link/ProjectLinkRuntime";
import type { EditorCommentActions } from "./comment-actions-context";
import {
  type CapturedCommentSelection,
  captureCommentSelection,
  noteFolderForHolder,
} from "./selection-range";

export function useEditorComments({
  editor,
  scrollRef,
  projectId,
  documentId,
  draftId,
  linkWorkId,
  holderUri,
  editable,
  active,
  schemaType,
}: {
  editor: Editor | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  projectId: string | null;
  documentId: string;
  draftId: string | null;
  linkWorkId: string | null;
  holderUri: string | null;
  editable: boolean;
  active: boolean;
  schemaType: string;
}) {
  const scope = useMemo(
    () => ({ projectId: projectId ?? "", documentId, draftId }),
    [projectId, documentId, draftId],
  );
  const isDocument = schemaType === "document" && Boolean(projectId);
  const hasCommentSurface = isDocument && classifyDocumentKind(holderUri ?? "") !== "comment";
  const { canCommentSpace } = useSpaceRole(scope.projectId);
  const canComment = hasCommentSurface && canCommentSpace;
  const noteFolder = useMemo(() => noteFolderForHolder(holderUri), [holderUri]);
  const canAttachNote = isDocument && editable && noteFolder !== null;
  const comments = useDocumentComments(scope, hasCommentSurface && active);
  const restore = useRestoreComment(scope);
  const [deleted, setDeleted] = useState<RemoveCommentResult | null>(null);

  const [showComments, setShowComments] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [composer, setComposer] = useState<CapturedCommentSelection | null>(null);

  const creator = useCreateLinkedDocument(projectId);
  const editorScope = useMemo(
    () => ({ projectId, workId: linkWorkId, draftId }),
    [projectId, linkWorkId, draftId],
  );
  const openLink = useEditorLinkDestination(editorScope);

  const openCommentComposer = useCallback(() => {
    if (composer || !canComment || !editor || editor.isDestroyed) return;
    setComposer(captureCommentSelection(editor, scrollRef.current));
  }, [canComment, composer, editor, scrollRef]);

  const attachNote = useCallback(() => {
    if (!canAttachNote || !editor || editor.isDestroyed || !noteFolder) return;
    const draft = resolveLinkDraft(editor);
    const slug = draft.text ? generateCommentSlug(draft.text) : "note";
    const created = creator.create({
      scheme: noteFolder.scheme,
      folderPath: noteFolder.folderPath,
      name: `${slug}.md`,
    });
    if (!created) {
      notifyFailure({
        key: `attach-note:${documentId}`,
        title: t`Couldn't create note`,
      });
      return;
    }
    const leaf = created.path.split("/").pop() ?? `${slug}.md`;
    const href = `./.context/${leaf}`;
    const result = commitLinkDraft(editor, draft, {
      text: draft.text || slug,
      href,
      ref: documentRef(created.node),
    });
    if (result === "refused" || result === "invalid") {
      notifyFailure({
        key: `attach-note-link:${documentId}`,
        title: t`Couldn't attach note`,
      });
      return;
    }
    void openLink({ documentId: created.node, focus: true });
  }, [canAttachNote, creator, documentId, editor, noteFolder, openLink]);

  // Keyboard shortcut: Cmd+Opt+M (macOS) / Ctrl+Alt+M (Windows/Linux) opens comment composer.
  useEffect(() => {
    if (!active || !canComment || !editor || editor.isDestroyed) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.altKey &&
        !event.shiftKey &&
        event.code === "KeyM"
      ) {
        event.preventDefault();
        openCommentComposer();
      }
    };
    const dom = editor.view.dom;
    dom.addEventListener("keydown", onKeyDown);
    return () => dom.removeEventListener("keydown", onKeyDown);
  }, [active, canComment, editor, openCommentComposer]);

  // Clear composer when switching documents.
  useEffect(() => {
    setComposer(null);
    setDeleted(null);
  }, [scope]);

  const actions = useMemo<EditorCommentActions>(
    () => ({
      canComment,
      canAttachNote,
      openCommentComposer,
      attachNote,
    }),
    [canComment, canAttachNote, openCommentComposer, attachNote],
  );

  return {
    scope,
    deleted,
    setDeleted,
    undoPending: restore.isPending,
    undoDelete: async () => {
      if (!deleted) return;
      try {
        await restore.mutateAsync(deleted);
        setDeleted((current) => (current === deleted ? null : current));
      } catch (error) {
        notifyFailure({
          key: `comment-restore:${deleted.commentDocumentId}`,
          title: t`Couldn't restore`,
          detail: error,
        });
      }
    },
    hasCommentSurface,
    canComment,
    comments,
    showComments,
    setShowComments,
    toggleShowComments: useCallback(() => setShowComments((v) => !v), []),
    showResolved,
    toggleShowResolved: useCallback(() => setShowResolved((v) => !v), []),
    composer,
    closeComposer: useCallback(() => setComposer(null), []),
    actions,
  };
}
