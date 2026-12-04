import { t } from "@lingui/core/macro";
import { documentRef } from "@meridian/contracts";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { useDocumentComments } from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { commitLinkDraft, resolveLinkDraft } from "@/core/editor/links";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOptionalOpenSideDocument } from "@/features/project/side/SideView";
import type { EditorCommentActions } from "./comment-actions-context";
import {
  type CapturedCommentSelection,
  captureCommentSelection,
  noteFolderForHolder,
  noteSlugFromText,
} from "./selection-range";

export function useEditorComments({
  editor,
  scrollRef,
  projectId,
  documentId,
  draftId,
  draftWorkId,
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
  draftWorkId: string | null;
  holderUri: string | null;
  editable: boolean;
  active: boolean;
  schemaType: string;
}) {
  const isDocument = schemaType === "document" && Boolean(projectId);
  const { canCommentSpace } = useSpaceRole(projectId ?? "");
  const canComment = isDocument && canCommentSpace;
  const noteFolder = useMemo(() => noteFolderForHolder(holderUri), [holderUri]);
  const canAttachNote = isDocument && editable && noteFolder !== null;

  const { comments } = useDocumentComments(
    { projectId, documentId, draftId, draftWorkId },
    { enabled: isDocument && active },
  );

  const [showComments, setShowComments] = useState(true);
  const [showResolved, setShowResolved] = useState(false);
  const [composer, setComposer] = useState<CapturedCommentSelection | null>(null);

  const creator = useCreateLinkedDocument(projectId);
  const openSideDocument = useOptionalOpenSideDocument();

  const openCommentComposer = useCallback(() => {
    if (!canComment || !editor || editor.isDestroyed) return;
    setComposer(captureCommentSelection(editor, scrollRef.current));
  }, [canComment, editor, scrollRef]);

  const attachNote = useCallback(() => {
    if (!canAttachNote || !editor || editor.isDestroyed || !noteFolder) return;
    const draft = resolveLinkDraft(editor);
    const slug = noteSlugFromText(draft.text);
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
    openSideDocument?.(created.node, draftWorkId ?? undefined);
  }, [canAttachNote, creator, documentId, draftWorkId, editor, noteFolder, openSideDocument]);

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
  }, [documentId]);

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
    isDocument,
    canComment,
    canAttachNote,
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
