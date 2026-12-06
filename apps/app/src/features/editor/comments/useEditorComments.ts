import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { useDocumentComments, useRestoreComment } from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { commentIdsInDoc } from "@/core/editor/comments";
import { resolveLinkDraft } from "@/core/editor/links";
import type { ChapterCommentsHandle } from "./ChapterCommentsSection";
import type { EditorCommentActions, NotePickerRequest } from "./comment-actions-context";
import { showCommentDraftHighlight } from "./comment-draft-highlight";
import { setNewCommentDraft, useNewCommentDraft } from "./comment-drafts";
import {
  captureCommentSelection,
  noteFolderForHolder,
  selectWordAtCursor,
} from "./selection-range";
import { useCommentMarginState } from "./useCommentMarginState";

const EMPTY_COMMENTS: readonly WritingCommentThread[] = [];
const EMPTY_ID_SET: ReadonlySet<string> = new Set();

export function useEditorComments({
  editor,
  scrollRef,
  chapterCommentsRef,
  projectId,
  documentId,
  draftId,
  holderUri,
  editable,
  active,
  roomHydrated,
  schemaType,
}: {
  editor: Editor | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  chapterCommentsRef: RefObject<ChapterCommentsHandle | null>;
  projectId: string | null;
  documentId: string;
  draftId: string | null;
  holderUri: string | null;
  editable: boolean;
  active: boolean;
  roomHydrated: boolean;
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
  const composer = useNewCommentDraft(scope);
  const [syncedDocCommentIds, setSyncedDocCommentIds] = useState<ReadonlySet<string> | null>(null);

  useEffect(() => {
    if (!roomHydrated || !editor || editor.isDestroyed || !hasCommentSurface) {
      setSyncedDocCommentIds(null);
      return;
    }
    const sync = () => {
      const next = commentIdsInDoc(editor.state.doc);
      setSyncedDocCommentIds((prev) => (prev && sameStringSet(prev, next) ? prev : next));
    };
    sync();
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) sync();
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [roomHydrated, editor, hasCommentSurface]);

  // Do not classify comments as anchored vs below-text until the chapter room has hydrated,
  // or anchored comments would flash in the bottom section first.
  const docCommentIds =
    roomHydrated && editor && !editor.isDestroyed && hasCommentSurface ? syncedDocCommentIds : null;

  const openComments = useMemo(() => comments.filter((item) => item.status === "open"), [comments]);
  const openAnchoredComments = useMemo(
    () =>
      docCommentIds
        ? openComments.filter((item) => docCommentIds.has(item.commentDocumentId))
        : EMPTY_COMMENTS,
    [openComments, docCommentIds],
  );
  const openChapterComments = useMemo(
    () =>
      docCommentIds
        ? openComments.filter((item) => !docCommentIds.has(item.commentDocumentId))
        : EMPTY_COMMENTS,
    [openComments, docCommentIds],
  );
  const resolvedComments = useMemo(
    () => comments.filter((item) => item.status === "resolved"),
    [comments],
  );
  const anchoredCommentIds = docCommentIds ?? EMPTY_ID_SET;
  const hasChapterCommentsSection =
    hasCommentSurface &&
    Boolean(projectId) &&
    (canComment || openChapterComments.length > 0 || resolvedComments.length > 0);

  const { marginState, unfoldMargin, toggleMargin } = useCommentMarginState(
    scrollRef,
    hasCommentSurface && roomHydrated && (openAnchoredComments.length > 0 || composer !== null),
  );

  const [notePicker, setNotePicker] = useState<NotePickerRequest | null>(null);
  const closeNotePicker = useCallback(() => setNotePicker(null), []);

  const openCommentComposer = useCallback(() => {
    if (!canComment || !editor || editor.isDestroyed) return;
    if (editor.state.selection.empty && !selectWordAtCursor(editor)) {
      chapterCommentsRef.current?.focusComposer();
      return;
    }
    if (composer) return;
    setNewCommentDraft(scope, {
      selection: captureCommentSelection(editor, scrollRef.current),
      body: "",
    });
    unfoldMargin();
  }, [canComment, chapterCommentsRef, composer, editor, scope, scrollRef, unfoldMargin]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !composer) return;
    const { from, to } = composer.selection;
    if (to <= from || to > editor.state.doc.content.size) return;
    return showCommentDraftHighlight(editor, from, to);
  }, [editor, composer]);

  const attachNote = useCallback(() => {
    if (!canAttachNote || !editor || editor.isDestroyed || !noteFolder) return;
    const draft = resolveLinkDraft(editor);
    const { left, bottom } = editor.view.coordsAtPos(draft.from);
    setNotePicker({ draft, at: { x: left, y: bottom }, folder: noteFolder });
  }, [canAttachNote, editor, noteFolder]);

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

  // Clear transient undo banner when switching documents (keep comment drafts in the draft store).
  useEffect(() => {
    setDeleted(null);
  }, [scope]);

  useEffect(() => {
    closeNotePicker();
  }, [active, closeNotePicker, holderUri, scope]);

  const actions = useMemo<EditorCommentActions>(
    () => ({
      canComment,
      canAttachNote,
      openCommentComposer,
      attachNote,
      notePicker,
      closeNotePicker,
    }),
    [canComment, canAttachNote, openCommentComposer, attachNote, notePicker, closeNotePicker],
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
    hasChapterCommentsSection,
    openCount: openComments.length,
    openChapterComments,
    resolvedComments,
    anchoredCommentIds,
    marginState,
    unfoldMargin,
    toggleMargin,
    canComment,
    comments,
    composer,
    closeComposer: useCallback(() => setNewCommentDraft(scope, null), [scope]),
    actions,
  };
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}
