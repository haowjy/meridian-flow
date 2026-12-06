import { plural, t } from "@lingui/core/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type CommentScope, useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { CommentComposer } from "@/components/comments/CommentComposer";
import {
  classifyLinkKind,
  commentDocumentIdOf,
  getCommentDisplay,
  getLinkAnswerCache,
  linkKeyOfMark,
} from "@/core/editor/links";
import { chipLinkTarget } from "@/core/editor/links/link-chip";
import { linkAt } from "@/core/editor/links/link-commands";
import { cn } from "@/lib/utils";
import { useChromeLayer } from "../chrome";
import {
  COMMENT_FOLDED_MARKER_GAP,
  COMMENT_FOLDED_MARKER_WIDTH,
  type CommentMarginState,
  commentColumnMetrics,
} from "../editor-column";
import { CommentThreadCard } from "./CommentThreadCard";
import { type NewCommentDraft, updateNewCommentDraftBody } from "./comment-drafts";
import type { CapturedCommentSelection } from "./selection-range";
import { COMMENT_ANCHOR, useCommentAnchors } from "./useCommentAnchors";

const CARD_VERTICAL_GAP = 10;
const ESTIMATED_CARD_HEIGHT = 128;
const MARKER_HEIGHT = 22;
const MARKER_VERTICAL_GAP = 6;
const COMPOSER_WIDTH = 288;
const NEW_COMMENT_ID = "new-comment";

const noSubscription = () => () => {};
const noComment = () => null;

export type ReplyFocusRequest = {
  commentId: string;
  seq: number;
};

type EditorCommentsLayerProps = {
  editor: Editor;
  scrollRef: RefObject<HTMLDivElement | null>;
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  comments: readonly WritingCommentThread[];
  marginState: CommentMarginState;
  onUnfoldMargin: () => void;
  canComment: boolean;
  composer: NewCommentDraft | null;
  onCloseComposer: () => void;
  replyRequest: ReplyFocusRequest | null;
  onClearReplyRequest: () => void;
};

export function EditorCommentsLayer({
  editor,
  scrollRef,
  scope,
  onDeleted,
  comments,
  marginState,
  onUnfoldMargin,
  canComment,
  composer,
  onCloseComposer,
  replyRequest,
  onClearReplyRequest,
}: EditorCommentsLayerProps) {
  const display = getCommentDisplay(editor);
  const activeCommentId = useSyncExternalStore(
    display?.subscribe ?? noSubscription,
    () => display?.activeCommentId ?? null,
    noComment,
  );
  const hoveredCommentId = useSyncExternalStore(
    display?.subscribe ?? noSubscription,
    () => display?.hoveredCommentId ?? null,
    noComment,
  );
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const layerRef = useRef<HTMLElement>(null);
  const pendingScrollIdRef = useRef<string | null>(null);
  const { containerWidth, proseRight, gutterRight, anchors } = useCommentAnchors(
    editor,
    scrollRef,
    marginState,
  );

  const commentById = useMemo(
    () => new Map(comments.map((item) => [item.commentDocumentId, item])),
    [comments],
  );

  useEffect(() => {
    display?.setStatuses(new Map(comments.map((item) => [item.commentDocumentId, item.status])));
  }, [display, comments]);

  useEffect(() => {
    return display?.registerClickHandler((commentId) => {
      if (commentById.get(commentId)?.status !== "open") return;
      display.setActiveCommentId(commentId);
      if (marginState === "open") {
        layerRef.current
          ?.querySelector(`[data-margin-comment="${CSS.escape(commentId)}"]`)
          ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
      }
    });
  }, [display, commentById, marginState]);

  useEffect(() => {
    if (!display) return;
    const updateActive = () => {
      const resolution = getLinkAnswerCache(editor);
      const { from } = editor.state.selection;
      const link = linkAt(editor.state, from) ?? linkAt(editor.state, from + 1);
      const key = link && linkKeyOfMark(link.attributes);
      const target = key && chipLinkTarget(key.href);
      const entry = resolution && key && resolution.read(key);
      display.setActiveCommentId(
        target && key && classifyLinkKind(target, entry, resolution?.baseUri ?? null) === "comment"
          ? commentDocumentIdOf(entry, key)
          : null,
      );
    };
    editor.on("selectionUpdate", updateActive);
    return () => {
      editor.off("selectionUpdate", updateActive);
    };
  }, [editor, display]);

  const marginAnchors = useMemo(
    () => anchors.filter(({ id }) => commentById.get(id)?.status === "open"),
    [anchors, commentById],
  );

  // Recompute the draft composer's anchor in this pane's coordinates (e.g. after switching Write ↔ Chat).
  const composerCoords = useMemo(() => {
    void containerWidth;
    void proseRight;
    if (!composer) return null;
    const { selection } = composer;
    const scroll = scrollRef.current;
    if (!scroll || editor.isDestroyed) return selection;
    const pos = Math.min(selection.from, editor.state.doc.content.size);
    try {
      const rect = scroll.getBoundingClientRect();
      const coords = editor.view.coordsAtPos(pos);
      return {
        ...selection,
        anchorTop: Math.max(0, coords.top - rect.top + scroll.scrollTop),
        top: Math.max(0, coords.bottom - rect.top + scroll.scrollTop + 8),
        left: Math.max(0, coords.left - rect.left + scroll.scrollLeft),
      };
    } catch {
      return selection;
    }
  }, [composer, containerWidth, proseRight, editor, scrollRef]);

  const marginStack = useMemo(
    () =>
      composerCoords
        ? [
            ...marginAnchors,
            {
              id: NEW_COMMENT_ID,
              top: composerCoords.anchorTop,
              startX: composerCoords.left,
              endY: composerCoords.top - 8,
            },
          ].sort((left, right) => left.top - right.top)
        : marginAnchors,
    [marginAnchors, composerCoords],
  );

  const showOpenMargin = marginState === "open" && proseRight > 0;
  const showFoldedMargin = marginState === "folded" && proseRight > 0;

  // Scroll a newly opened or reply-targeted card into view once the open margin renders it.
  useEffect(() => {
    const targetId = pendingScrollIdRef.current ?? replyRequest?.commentId ?? null;
    if (!targetId || !showOpenMargin) return;
    const card = layerRef.current?.querySelector(`[data-margin-comment="${CSS.escape(targetId)}"]`);
    if (!card) return;
    pendingScrollIdRef.current = null;
    card.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
    if (replyRequest?.commentId === targetId) {
      onClearReplyRequest();
    }
  }, [showOpenMargin, marginAnchors, replyRequest, onClearReplyRequest]);

  const marginCardIds = marginStack.map((item) => item.id).join("\0");

  useLayoutEffect(() => {
    void marginCardIds;
    if (!showOpenMargin || !layerRef.current) return;
    const observer = new ResizeObserver((entries) => {
      setCardHeights((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const { target } of entries) {
          const el = target as HTMLElement;
          const id = el.dataset.marginComment;
          if (!id) continue;
          const height = Math.ceil(el.offsetHeight);
          if (next[id] !== height) {
            next[id] = height;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    });
    for (const card of layerRef.current.querySelectorAll("[data-margin-comment]")) {
      observer.observe(card);
    }
    return () => observer.disconnect();
  }, [showOpenMargin, marginCardIds]);

  const { gap: columnGap, width: cardWidth, rightPad } = commentColumnMetrics(containerWidth);
  const marginLeft =
    containerWidth > 0
      ? Math.min(gutterRight + columnGap, Math.max(0, containerWidth - cardWidth - rightPad))
      : gutterRight + columnGap;
  const markerLeft =
    containerWidth > 0
      ? Math.min(
          gutterRight + COMMENT_FOLDED_MARKER_GAP,
          Math.max(0, containerWidth - COMMENT_FOLDED_MARKER_WIDTH - 6),
        )
      : gutterRight + COMMENT_FOLDED_MARKER_GAP;

  let nextTop = 16;
  let composerTop = 0;

  const openCards: Array<{
    id: string;
    top: number;
    startX: number;
    endY: number;
    item: WritingCommentThread;
  }> = [];
  if (showOpenMargin) {
    for (const { id: commentId, top: anchorTop, startX, endY } of marginStack) {
      const top = Math.max(anchorTop - 4, nextTop);
      nextTop = top + (cardHeights[commentId] ?? ESTIMATED_CARD_HEIGHT) + CARD_VERTICAL_GAP;
      if (commentId === NEW_COMMENT_ID) {
        composerTop = top;
        continue;
      }
      const item = commentById.get(commentId);
      if (item) openCards.push({ id: commentId, top, startX, endY, item });
    }
  }

  const connectorId = hoveredCommentId ?? activeCommentId;
  const connectorCard =
    showOpenMargin && connectorId
      ? (openCards.find((card) => card.id === connectorId) ?? null)
      : null;
  const connectorTargetLeft =
    connectorCard && activeCommentId === connectorCard.id ? marginLeft - 4 : marginLeft;
  const connectorElbowX = connectorCard
    ? Math.min(connectorTargetLeft - 8, Math.max(connectorCard.startX, gutterRight + 4))
    : 0;

  const openCreatedComment = (commentId: string) => {
    onCloseComposer();
    pendingScrollIdRef.current = commentId;
    onUnfoldMargin();
    display?.setActiveCommentId(commentId);
  };

  const composerCard = composer ? (
    <NewCommentCard
      editor={editor}
      scope={scope}
      draft={composer}
      onClose={() => {
        onCloseComposer();
        editor.view.focus();
      }}
      onDismiss={onCloseComposer}
      onDone={openCreatedComment}
    />
  ) : null;

  return (
    <section
      ref={layerRef}
      className="pointer-events-none absolute inset-x-0 top-0 z-20"
      aria-label={t`Document comments`}
    >
      {connectorCard && connectorTargetLeft > connectorCard.startX ? (
        <svg
          aria-hidden
          data-comment-connector={connectorCard.id}
          className="pointer-events-none absolute inset-0 overflow-visible"
        >
          <path
            d={`M ${connectorCard.startX} ${connectorCard.endY} L ${connectorElbowX} ${connectorCard.endY} L ${connectorTargetLeft} ${connectorCard.top + 20}`}
            fill="none"
            stroke="color-mix(in oklch, var(--color-comment-bg-active) 55%, var(--color-foreground))"
            strokeWidth={1.25}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}

      {showOpenMargin
        ? openCards.map(({ id: commentId, top, item }) => (
            <div
              key={commentId}
              data-margin-comment={commentId}
              style={{ top, left: marginLeft, width: cardWidth }}
              className={cn(
                "pointer-events-auto absolute transition-[top,transform] duration-150 ease-out motion-reduce:transition-none",
                activeCommentId === commentId && "-translate-x-1",
              )}
            >
              <CommentThreadCard
                scope={scope}
                onDeleted={onDeleted}
                item={item}
                canComment={canComment}
                active={activeCommentId === commentId}
                openReplySignal={
                  replyRequest?.commentId === commentId ? replyRequest.seq : undefined
                }
                onSelect={() => {
                  display?.setActiveCommentId(commentId);
                  editor.view.dom
                    .querySelector(`${COMMENT_ANCHOR}[data-comment-id="${CSS.escape(commentId)}"]`)
                    ?.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
                }}
                onMouseEnter={() => display?.setHoveredCommentId(commentId)}
                onMouseLeave={() => display?.setHoveredCommentId(null)}
              />
            </div>
          ))
        : null}

      {showFoldedMargin
        ? marginAnchors.map(({ id: commentId, top: anchorTop }) => {
            const item = commentById.get(commentId);
            if (!item) return null;
            const top = Math.max(anchorTop, nextTop);
            nextTop = top + MARKER_HEIGHT + MARKER_VERTICAL_GAP;
            const messageCount = 1 + item.replies.length;
            const isActive = activeCommentId === commentId || hoveredCommentId === commentId;
            return (
              <button
                key={commentId}
                type="button"
                data-margin-marker={commentId}
                aria-label={plural(messageCount, {
                  one: "# comment on this passage",
                  other: "# comments on this passage",
                })}
                style={{ top, left: markerLeft }}
                onClick={() => {
                  pendingScrollIdRef.current = commentId;
                  display?.setActiveCommentId(commentId);
                  onUnfoldMargin();
                }}
                onMouseEnter={() => display?.setHoveredCommentId(commentId)}
                onMouseLeave={() => display?.setHoveredCommentId(null)}
                className={cn(
                  "pointer-events-auto absolute inline-flex h-[22px] min-w-[24px] cursor-pointer items-center justify-center rounded-full border bg-card px-1.5 text-[11px] font-medium tabular-nums shadow-raise transition-[top,border-color,color,box-shadow] duration-150 ease-out motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-focus",
                  isActive
                    ? "border-foreground/25 text-foreground shadow-float"
                    : "border-border-subtle text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                {messageCount}
              </button>
            );
          })
        : null}

      {/* One mount for the new-comment box in both margin states, so folding never drops a draft. */}
      {composer && composerCoords ? (
        <div
          key={NEW_COMMENT_ID}
          data-margin-comment={showOpenMargin ? NEW_COMMENT_ID : undefined}
          style={
            showOpenMargin
              ? { top: composerTop, left: marginLeft, width: cardWidth }
              : floatingComposerPosition(composerCoords, containerWidth)
          }
          className={cn(
            "pointer-events-auto absolute",
            showOpenMargin
              ? "-translate-x-1 transition-[top] duration-150 ease-out motion-reduce:transition-none"
              : "z-30 w-72 max-w-[calc(100%-2rem)]",
          )}
        >
          {composerCard}
        </div>
      ) : null}
    </section>
  );
}

function floatingComposerPosition(selection: CapturedCommentSelection, containerWidth: number) {
  const width =
    containerWidth > 0
      ? Math.min(COMPOSER_WIDTH, Math.max(0, containerWidth - 32))
      : COMPOSER_WIDTH;
  const maxLeft = containerWidth > 0 ? Math.max(16, containerWidth - width - 16) : selection.left;
  return { top: selection.top, left: Math.max(16, Math.min(selection.left, maxLeft)) };
}

function NewCommentCard({
  editor,
  scope,
  draft,
  onClose,
  onDismiss,
  onDone,
}: {
  editor: Editor;
  scope: CommentScope;
  draft: NewCommentDraft;
  /** Escape while empty: close and put the caret back in the text. */
  onClose: () => void;
  /** Clicked away while empty: close without taking focus back. */
  onDismiss: () => void;
  onDone: (commentId: string) => void;
}) {
  const { body, selection } = draft;
  const addMutation = useAddComment(scope);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [focused, setFocused] = useState(() => !body);
  // While focused, an open layer keeps the right-click menu closing behind this box from handing the caret
  // back to the prose. Closed once blurred, so Escape elsewhere doesn't discard a kept draft.
  useChromeLayer(editor, {
    id: "comment-composer",
    open: focused,
    close: () => {
      if (!body.trim()) onClose();
      else textareaRef.current?.blur();
    },
  });

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed || addMutation.isPending) return;
    try {
      const result = await addMutation.mutateAsync({
        body: trimmed,
        ...(selection.range ? { range: selection.range } : {}),
        ...(selection.passage ? { passage: selection.passage } : {}),
      });
      onDone(result.comment.commentDocumentId);
    } catch (error) {
      notifyFailure({
        key: `comment-add:${scope.documentId}`,
        title: t`Couldn't add comment`,
        detail: error,
      });
    }
  };

  return (
    <div
      role="dialog"
      aria-label={t`New comment`}
      className="rounded-lg border border-border-subtle bg-card py-1.5 pr-1.5 pl-3 shadow-float"
    >
      <CommentComposer
        ref={textareaRef}
        value={body}
        onChange={(next) => updateNewCommentDraftBody(scope, next)}
        onSubmit={submit}
        onCloseEmpty={onClose}
        onDismissEmpty={onDismiss}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={t`Add a comment…`}
        submitLabel={t`Comment`}
        disabled={addMutation.isPending}
        autoFocus={!body}
        className="gap-1"
      />
    </div>
  );
}
