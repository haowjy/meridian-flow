import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { type RefObject, useCallback, useEffect, useMemo, useState } from "react";
import { useDocumentComments, useRestoreComment } from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import { commentIdsInDoc } from "@/core/editor/comments";
import { highlightRange } from "../range-highlight";
import type { ChapterCommentsHandle } from "./ChapterCommentsSection";
import type { EditorCommentActions } from "./comment-actions-context";
import { setNewCommentDraft, useNewCommentDraft } from "./comment-drafts";
import { captureCommentSelection, selectWordAtCursor } from "./selection-range";
import { useCommentMarginState } from "./useCommentMarginState";

const draftHighlightKey = new PluginKey<DecorationSet>("comment-draft-highlight");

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
  active,
  enabled = true,
  roomHydrated,
  schemaType,
  hasReferences,
}: {
  editor: Editor | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  chapterCommentsRef: RefObject<ChapterCommentsHandle | null>;
  projectId: string | null;
  documentId: string;
  draftId: string | null;
  holderUri: string | null;
  active: boolean;
  enabled?: boolean;
  roomHydrated: boolean;
  schemaType: string;
  hasReferences: boolean;
}) {
  const scope = useMemo(
    () => ({ projectId: projectId ?? "", documentId, draftId }),
    [projectId, documentId, draftId],
  );
  const isDocument = schemaType === "document" && Boolean(projectId);
  const hasCommentSurface =
    enabled && isDocument && classifyDocumentKind(holderUri ?? "") !== "comment";
  const { canCommentSpace } = useSpaceRole(scope.projectId);
  const canComment = hasCommentSurface && canCommentSpace;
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
  const hasOpenPassageComments =
    hasCommentSurface && roomHydrated && (openAnchoredComments.length > 0 || composer !== null);

  const {
    viewMode,
    setViewMode,
    effectiveInlineComments,
    setInlineCommentDisplay,
    revealInlineComments,
    commentsVisible,
    ensureCommentsVisible,
    rightColumnMode,
    rightColumnOpen,
    commentsMarginOpen,
    unfoldMargin,
    toggleMargin,
    toggleReferences,
  } = useCommentMarginState(scrollRef, hasOpenPassageComments, hasReferences);

  const openCommentComposer = useCallback(() => {
    if (!canComment || !editor || editor.isDestroyed) return;
    if (editor.state.selection.empty && !selectWordAtCursor(editor)) {
      ensureCommentsVisible();
      chapterCommentsRef.current?.focusComposer();
      return;
    }
    if (composer) {
      unfoldMargin();
      return;
    }
    setNewCommentDraft(scope, {
      selection: captureCommentSelection(editor, scrollRef.current),
      draft: null,
    });
    unfoldMargin();
  }, [
    canComment,
    chapterCommentsRef,
    composer,
    editor,
    ensureCommentsVisible,
    scope,
    scrollRef,
    unfoldMargin,
  ]);

  useEffect(() => {
    if (!editor || editor.isDestroyed || !composer) return;
    const { from, to } = composer.selection;
    if (to <= from || to > editor.state.doc.content.size) return;
    return highlightRange(editor, draftHighlightKey, from, to, "meridian-comment-draft");
  }, [editor, composer]);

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

  const actions = useMemo<EditorCommentActions>(
    () => ({
      canComment,
      openCommentComposer,
    }),
    [canComment, openCommentComposer],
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
    hasOpenPassageComments,
    openCount: openComments.length,
    openChapterComments,
    resolvedComments,
    anchoredCommentIds,
    viewMode,
    setViewMode,
    effectiveInlineComments,
    setInlineCommentDisplay,
    revealInlineComments,
    commentsVisible,
    rightColumnMode,
    rightColumnOpen,
    commentsMarginOpen,
    unfoldMargin,
    toggleMargin,
    toggleReferences,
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
