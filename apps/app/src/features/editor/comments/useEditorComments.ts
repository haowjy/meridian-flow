import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { RemoveCommentResult } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDocumentComments, useRestoreComment } from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import {
  classifyLinkKind,
  commentDocumentIdOf,
  getCommentDisplay,
  getLinkAnswerCache,
  linkKeyOfMark,
  resolveLinkDraft,
} from "@/core/editor/links";
import { chipLinkTarget } from "@/core/editor/links/link-chip";
import type { ChapterCommentsHandle } from "./ChapterCommentsSection";
import type { EditorCommentActions, NotePickerRequest } from "./comment-actions-context";
import { showCommentDraftHighlight } from "./comment-draft-highlight";
import { setNewCommentDraft, useNewCommentDraft } from "./comment-drafts";
import type { ReplyFocusRequest } from "./EditorCommentsLayer";
import {
  captureCommentSelection,
  noteFolderForHolder,
  selectWordAtCursor,
} from "./selection-range";
import { useCommentMarginState } from "./useCommentMarginState";

function linkedCommentIdsInDoc(editor: Editor): Set<string> {
  const ids = new Set<string>();
  const resolution = getLinkAnswerCache(editor);
  const baseUri = resolution?.baseUri ?? null;
  editor.state.doc.descendants((node) => {
    if (!node.isInline || node.marks.length === 0) return;
    for (const mark of node.marks) {
      if (mark.type.name !== "link") continue;
      const key = linkKeyOfMark(mark.attrs);
      if (!key) continue;
      const target = chipLinkTarget(key.href);
      if (!target) continue;
      const entry = resolution?.read(key) ?? null;
      if (classifyLinkKind(target, entry, baseUri) !== "comment") continue;
      const id = commentDocumentIdOf(entry, key);
      if (id) ids.add(id);
    }
  });
  return ids;
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) {
    if (!b.has(id)) return false;
  }
  return true;
}

function findOpenCommentIdInSelection(
  editor: Editor,
  openCommentIds: ReadonlySet<string>,
): string | null {
  const { state } = editor;
  const { from, to, empty } = state.selection;
  if (empty || openCommentIds.size === 0) return null;
  const resolution = getLinkAnswerCache(editor);
  const baseUri = resolution?.baseUri ?? null;
  let found: string | null = null;

  state.doc.nodesBetween(from, to, (node) => {
    if (found) return false;
    if (!node.isInline || node.marks.length === 0) return true;
    for (const mark of node.marks) {
      if (mark.type.name !== "link") continue;
      const key = linkKeyOfMark(mark.attrs);
      if (!key) continue;
      const target = chipLinkTarget(key.href);
      if (!target) continue;
      const entry = resolution?.read(key) ?? null;
      if (classifyLinkKind(target, entry, baseUri) !== "comment") continue;
      const id = commentDocumentIdOf(entry, key);
      if (id && openCommentIds.has(id)) {
        found = id;
        return false;
      }
    }
    return true;
  });

  return found;
}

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
  const [replyRequest, setReplyRequest] = useState<ReplyFocusRequest | null>(null);
  const [docLinkedIds, setDocLinkedIds] = useState<ReadonlySet<string>>(() => new Set());
  const seenInDocRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    seenInDocRef.current = new Set();
    if (!editor || editor.isDestroyed || !hasCommentSurface) {
      setDocLinkedIds(new Set());
      return;
    }
    const syncLinkedIds = () => {
      if (editor.isDestroyed) return;
      const next = linkedCommentIdsInDoc(editor);
      for (const id of next) seenInDocRef.current.add(id);
      setDocLinkedIds((prev) => (sameStringSet(prev, next) ? prev : next));
    };
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (transaction.docChanged) syncLinkedIds();
    };
    syncLinkedIds();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, hasCommentSurface, scope]);

  const effectiveAttachment = useCallback(
    (item: (typeof comments)[number]): "anchored" | "unlinked" => {
      if (docLinkedIds.has(item.commentDocumentId)) return "anchored";
      if (item.attachment === "anchored" && seenInDocRef.current.has(item.commentDocumentId)) {
        return "unlinked";
      }
      return item.attachment;
    },
    [docLinkedIds],
  );

  const openComments = useMemo(() => comments.filter((item) => item.status === "open"), [comments]);
  const openAnchoredComments = useMemo(
    () => openComments.filter((item) => effectiveAttachment(item) === "anchored"),
    [openComments, effectiveAttachment],
  );
  const openChapterComments = useMemo(
    () => openComments.filter((item) => effectiveAttachment(item) === "unlinked"),
    [openComments, effectiveAttachment],
  );
  const resolvedComments = useMemo(
    () => comments.filter((item) => item.status === "resolved"),
    [comments],
  );
  const openAnchoredIds = useMemo(
    () => new Set(openAnchoredComments.map((item) => item.commentDocumentId)),
    [openAnchoredComments],
  );
  const hasChapterCommentsSection =
    hasCommentSurface &&
    Boolean(projectId) &&
    (canComment || openChapterComments.length > 0 || resolvedComments.length > 0);

  const { marginState, unfoldMargin, toggleMargin } = useCommentMarginState(
    scrollRef,
    hasCommentSurface && (openAnchoredComments.length > 0 || composer !== null),
  );

  const [notePicker, setNotePicker] = useState<NotePickerRequest | null>(null);
  const closeNotePicker = useCallback(() => setNotePicker(null), []);

  const openCommentComposer = useCallback(() => {
    if (!canComment || !editor || editor.isDestroyed) return;
    if (editor.state.selection.empty && !selectWordAtCursor(editor)) {
      chapterCommentsRef.current?.focusComposer();
      return;
    }
    const existingId = findOpenCommentIdInSelection(editor, openAnchoredIds);
    if (existingId) {
      setNewCommentDraft(scope, null);
      unfoldMargin();
      getCommentDisplay(editor)?.setActiveCommentId(existingId);
      setReplyRequest((prev) => ({ commentId: existingId, seq: (prev?.seq ?? 0) + 1 }));
      return;
    }
    if (composer) return;
    setNewCommentDraft(scope, {
      selection: captureCommentSelection(editor, scrollRef.current),
      body: "",
    });
    unfoldMargin();
  }, [
    canComment,
    chapterCommentsRef,
    composer,
    editor,
    openAnchoredIds,
    scope,
    scrollRef,
    unfoldMargin,
  ]);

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

  // Clear transient requests when switching documents (keep comment drafts in the draft store).
  useEffect(() => {
    setReplyRequest(null);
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
    marginState,
    unfoldMargin,
    toggleMargin,
    canComment,
    comments,
    composer,
    closeComposer: useCallback(() => setNewCommentDraft(scope, null), [scope]),
    replyRequest,
    clearReplyRequest: useCallback(() => setReplyRequest(null), []),
    actions,
  };
}
