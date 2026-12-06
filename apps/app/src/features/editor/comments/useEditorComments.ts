import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type {
  MoveCommentsResult,
  RemoveCommentResult,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useDocumentComments,
  useMoveComments,
  useRestoreComment,
} from "@/client/query/useComments";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { notifyFailure } from "@/components/app/failure-toast";
import {
  commentIdsInDoc,
  getCommentDisplay,
  removeCommentMarksInDoc,
} from "@/core/editor/comments";
import type { DocumentHistory } from "@/core/editor/editor-history";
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
  history,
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
  history: DocumentHistory;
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
  const moveComments = useMoveComments(scope);
  const moveCommentsRef = useRef(moveComments.mutateAsync);
  moveCommentsRef.current = moveComments.mutateAsync;
  const [deleted, setDeleted] = useState<RemoveCommentResult | null>(null);
  const composer = useNewCommentDraft(scope);
  const [syncedDocCommentIds, setSyncedDocCommentIds] = useState<ReadonlySet<string> | null>(null);

  useEffect(() => {
    const display = getCommentDisplay(editor);
    if (!display || !hasCommentSurface || !projectId) return;
    display.setContext({
      documentId,
      onPasteMoveComments(movesBySource, view) {
        const requested = new Set<string>();
        const batches: Array<{ fromDocumentId: string; commentIds: string[] }> = [];
        for (const [fromDocumentId, ids] of movesBySource) {
          if (ids.length === 0) continue;
          batches.push({ fromDocumentId, commentIds: [...ids] });
          for (const id of ids) requested.add(id);
        }
        if (batches.length === 0) return;

        let moved: MoveCommentsResult["moved"] = [];
        let chain: Promise<void> = Promise.all(
          batches.map(({ fromDocumentId, commentIds }) =>
            moveCommentsRef.current({
              commentIds,
              fromDocumentId,
              toDocumentId: documentId,
            }),
          ),
        )
          .then((results) => {
            moved = results.flatMap((result) => result.moved);
            const movedIds = new Set(moved.map((item) => item.commentDocumentId));
            const unmovedIds = new Set<string>();
            for (const id of requested) {
              if (!movedIds.has(id)) unmovedIds.add(id);
            }
            if (unmovedIds.size > 0) removeCommentMarksInDoc(view, unmovedIds);
          })
          .catch((error) => {
            removeCommentMarksInDoc(view, requested);
            notifyFailure({
              key: `comment-move:${documentId}`,
              title: t`Couldn't move comment`,
              detail: error,
            });
          });

        const byPriorChapter = () => {
          const grouped = new Map<string, string[]>();
          for (const item of moved) {
            if (!item.fromDocumentId) continue;
            const ids = grouped.get(item.fromDocumentId) ?? [];
            ids.push(item.commentDocumentId);
            grouped.set(item.fromDocumentId, ids);
          }
          return grouped;
        };

        history.pushOutside(
          {
            undo: () => {
              chain = chain
                .then(async () => {
                  const grouped = byPriorChapter();
                  if (grouped.size === 0) return;
                  await Promise.all(
                    [...grouped.entries()].map(([priorDocumentId, commentIds]) =>
                      moveCommentsRef.current({
                        commentIds,
                        fromDocumentId: documentId,
                        toDocumentId: priorDocumentId,
                      }),
                    ),
                  );
                })
                .catch((error) => {
                  notifyFailure({
                    key: `comment-move-undo:${documentId}`,
                    title: t`Couldn't undo`,
                    detail: error,
                  });
                });
            },
            redo: () => {
              chain = chain
                .then(async () => {
                  const grouped = byPriorChapter();
                  if (grouped.size === 0) return;
                  await Promise.all(
                    [...grouped.entries()].map(([priorDocumentId, commentIds]) =>
                      moveCommentsRef.current({
                        commentIds,
                        fromDocumentId: priorDocumentId,
                        toDocumentId: documentId,
                      }),
                    ),
                  );
                })
                .catch((error) => {
                  notifyFailure({
                    key: `comment-move-redo:${documentId}`,
                    title: t`Couldn't redo`,
                    detail: error,
                  });
                });
            },
          },
          { join: true },
        );
      },
    });
    return () => {
      display.setContext(null);
    };
  }, [editor, hasCommentSurface, projectId, documentId, history]);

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
