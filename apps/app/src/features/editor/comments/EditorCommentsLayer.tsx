import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { X } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { type CommentScope, useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { IconButton } from "@/components/ui/icon-button";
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
import { CommentThreadCard } from "./CommentThreadCard";
import type { CapturedCommentSelection } from "./selection-range";
import { COMMENT_ANCHOR, useCommentAnchors } from "./useCommentAnchors";

const MARGIN_CARD_WIDTH = 256;
const MARGIN_GAP = 24;
const MARGIN_RIGHT_PAD = 16;
const CARD_VERTICAL_GAP = 10;
const ESTIMATED_CARD_HEIGHT = 128;
const ESTIMATED_UNLINKED_FOLDED_HEIGHT = 30;
const UNLINKED_GROUP_KEY = "__unlinked__";
const TOP_BUBBLE_OFFSET = 16;
const TOP_BUBBLE_CLEARANCE = 46;

const noSubscription = () => () => {};
const noComment = () => null;

type EditorCommentsLayerProps = {
  editor: Editor;
  scrollRef: RefObject<HTMLDivElement | null>;
  scope: CommentScope;
  onDeleted: (receipt: RemoveCommentResult) => void;
  comments: readonly WritingCommentThread[];
  showComments: boolean;
  canComment: boolean;
  composer: CapturedCommentSelection | null;
  onCloseComposer: () => void;
};

export function EditorCommentsLayer({
  editor,
  scrollRef,
  scope,
  onDeleted,
  comments,
  showComments,
  canComment,
  composer,
  onCloseComposer,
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
  const [popover, setPopover] = useState<{ ids: string[]; top: number } | null>(null);
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});
  const [unlinkedOpen, setUnlinkedOpen] = useState(false);
  const unlinkedListId = useId();
  const layerRef = useRef<HTMLElement>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { containerWidth, proseRight, gutterRight, paragraphs } = useCommentAnchors(
    editor,
    scrollRef,
  );

  const commentById = useMemo(
    () => new Map(comments.map((item) => [item.commentDocumentId, item])),
    [comments],
  );

  useEffect(() => {
    display?.setStatuses(new Map(comments.map((item) => [item.commentDocumentId, item.status])));
  }, [display, comments]);

  const canFitMargin =
    containerWidth > 0 &&
    proseRight > 0 &&
    gutterRight + MARGIN_GAP + MARGIN_CARD_WIDTH + MARGIN_RIGHT_PAD <= containerWidth;

  const showMargin = showComments && canFitMargin;
  const showBubbles = showComments && !canFitMargin && containerWidth > 0;

  // Clear open popover when hiding comments or expanding into the wide margin.
  useEffect(() => {
    if (!showComments || showMargin) setPopover(null);
  }, [showComments, showMargin]);

  useEffect(() => {
    return display?.registerClickHandler((commentId, anchorEl) => {
      if (!showComments) return;
      if (commentById.get(commentId)?.status !== "open") return;
      display.setActiveCommentId(commentId);
      if (showMargin) {
        layerRef.current
          ?.querySelector(`[data-margin-comment="${CSS.escape(commentId)}"]`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } else {
        const scroll = scrollRef.current;
        if (scroll) {
          const top = anchorEl.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
          setPopover({ ids: [commentId], top: Math.max(16, top + scroll.scrollTop) });
        }
      }
    });
  }, [display, scrollRef, showComments, showMargin, commentById]);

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

  // Dismiss single floating popover on Escape or outside click.
  useEffect(() => {
    if (!popover) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopover(null);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (popoverRef.current?.contains(target)) return;
      if (
        target instanceof Element &&
        (target.closest("[data-comment-gutter-bubble]") ||
          target.closest('a[data-link-kind="comment"]'))
      )
        return;
      setPopover(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [popover]);

  const openUnlinked = useMemo(
    () => comments.filter((item) => item.status === "open" && item.attachment === "unlinked"),
    [comments],
  );

  useEffect(() => {
    setUnlinkedOpen(false);
  }, [scope.documentId]);

  useEffect(() => {
    if (openUnlinked.length === 0) {
      setUnlinkedOpen(false);
      setCardHeights((prev) => {
        if (!(UNLINKED_GROUP_KEY in prev)) return prev;
        const { [UNLINKED_GROUP_KEY]: _, ...rest } = prev;
        return rest;
      });
    }
  }, [openUnlinked.length]);

  const visibleParagraphs = useMemo(
    () =>
      paragraphs
        .map((paragraph) => ({
          ...paragraph,
          anchors: paragraph.anchors.filter(({ id }) => commentById.get(id)?.status === "open"),
        }))
        .filter(({ anchors }) => anchors.length),
    [paragraphs, commentById],
  );

  const marginAnchors = useMemo(() => {
    const seen = new Set<string>();
    return visibleParagraphs.flatMap(({ anchors }) =>
      anchors.filter(({ id }) => {
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      }),
    );
  }, [visibleParagraphs]);

  useLayoutEffect(() => {
    if (!showMargin || !layerRef.current) return;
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
  }, [showMargin, openUnlinked, marginAnchors]);

  let nextTop = 16;
  const marginLeft = gutterRight + MARGIN_GAP;
  const bubbleLeft =
    gutterRight > proseRight && gutterRight + 34 > containerWidth
      ? 12
      : Math.max(12, Math.min(containerWidth - 34, gutterRight + 10));
  const popoverLeft = Math.max(12, Math.min(containerWidth - 288 - 16, proseRight - 240));
  const popoverItems =
    popover?.ids
      .map((id) => commentById.get(id))
      .filter((item): item is WritingCommentThread => Boolean(item)) ?? [];

  const openCreatedComment = (commentId: string) => {
    onCloseComposer();
    display?.setActiveCommentId(commentId);
    if (showMargin) {
      if (composer && !composer.range) setUnlinkedOpen(true);
    } else if (composer) {
      setPopover({ ids: [commentId], top: Math.max(16, composer.top) });
    }
  };

  const unlinkedCardTop = nextTop;
  if (showMargin && openUnlinked.length > 0) {
    nextTop =
      unlinkedCardTop +
      (cardHeights[UNLINKED_GROUP_KEY] ?? ESTIMATED_UNLINKED_FOLDED_HEIGHT) +
      CARD_VERTICAL_GAP;
  }

  return (
    <section
      ref={layerRef}
      className="pointer-events-none absolute inset-x-0 top-0 z-20"
      aria-label={t`Document comments`}
    >
      {/* Expanded wide-pane floating margin cards: folded document-level comments at the top, then anchored comments */}
      {showMargin && openUnlinked.length > 0 ? (
        <div
          data-margin-comment={UNLINKED_GROUP_KEY}
          data-unlinked-comment=""
          style={{ top: unlinkedCardTop, left: marginLeft, width: MARGIN_CARD_WIDTH }}
          className="pointer-events-auto absolute rounded-lg border border-border-subtle bg-card shadow-raise"
        >
          <FoldToggle
            open={unlinkedOpen}
            onToggle={() => setUnlinkedOpen((v) => !v)}
            aria-controls={unlinkedListId}
            className="w-full px-3 text-xs font-medium"
          >
            <span className="truncate">
              {plural(openUnlinked.length, {
                one: "# comment on this document",
                other: "# comments on this document",
              })}
            </span>
          </FoldToggle>
          {unlinkedOpen ? (
            <div id={unlinkedListId} className="flex flex-col border-t border-border-subtle">
              {openUnlinked.map((item) => (
                <CommentThreadCard
                  key={item.commentDocumentId}
                  scope={scope}
                  onDeleted={onDeleted}
                  item={item}
                  canComment={canComment}
                  showQuote
                  className="rounded-none border-0 bg-transparent shadow-none not-first:border-t not-first:border-border-subtle"
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {showMargin
        ? marginAnchors.map(({ id: commentId, top: anchorTop }) => {
            const item = commentById.get(commentId);
            if (!item) return null;
            const top = Math.max(anchorTop - 4, nextTop);
            nextTop = top + (cardHeights[commentId] ?? ESTIMATED_CARD_HEIGHT) + CARD_VERTICAL_GAP;
            return (
              <div
                key={commentId}
                data-margin-comment={commentId}
                style={{ top, left: marginLeft, width: MARGIN_CARD_WIDTH }}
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
                  active={activeCommentId === commentId || hoveredCommentId === commentId}
                  onSelect={() => {
                    display?.setActiveCommentId(commentId);
                    editor.view.dom
                      .querySelector(
                        `${COMMENT_ANCHOR}[data-comment-id="${CSS.escape(commentId)}"]`,
                      )
                      ?.scrollIntoView({ block: "center", behavior: "smooth" });
                  }}
                  onMouseEnter={() => display?.setHoveredCommentId(commentId)}
                  onMouseLeave={() => display?.setHoveredCommentId(null)}
                />
              </div>
            );
          })
        : null}

      {/* Narrow-pane quiet numbered gutter bubbles (only when comments are shown) */}
      {showBubbles && openUnlinked.length > 0
        ? (() => {
            const ids = openUnlinked.map((item) => item.commentDocumentId);
            const isActive = ids.some(
              (id) =>
                id === activeCommentId || id === hoveredCommentId || popover?.ids.includes(id),
            );
            return (
              <button
                type="button"
                data-comment-gutter-bubble=""
                data-unlinked-bubble=""
                aria-label={t`View document comments (${ids.length})`}
                aria-expanded={Boolean(
                  popover?.top === TOP_BUBBLE_OFFSET && popover.ids.some((id) => ids.includes(id)),
                )}
                style={{ top: TOP_BUBBLE_OFFSET, left: bubbleLeft }}
                onClick={() => {
                  setPopover({ ids, top: TOP_BUBBLE_OFFSET });
                  display?.setActiveCommentId(ids[0] ?? null);
                }}
                onMouseEnter={() => display?.setHoveredCommentId(ids[0] ?? null)}
                onMouseLeave={() => display?.setHoveredCommentId(null)}
                className={cn(
                  "pointer-events-auto absolute inline-flex size-6 items-center justify-center rounded-full border text-[11px] font-semibold shadow-raise transition-colors",
                  isActive
                    ? "border-comment-ink bg-comment-bg-active text-comment-ink"
                    : "border-comment-border bg-card text-comment-ink hover:bg-comment-bg",
                )}
              >
                {ids.length}
              </button>
            );
          })()
        : null}

      {showBubbles
        ? visibleParagraphs.map(({ key, top, anchors }) => {
            const ids = anchors.map(({ id }) => id);
            const bubbleTop = openUnlinked.length > 0 ? Math.max(top, TOP_BUBBLE_CLEARANCE) : top;
            const isActive = ids.some(
              (id) =>
                id === activeCommentId || id === hoveredCommentId || popover?.ids.includes(id),
            );
            return (
              <button
                key={key}
                type="button"
                data-comment-gutter-bubble=""
                aria-label={t`View comments (${ids.length})`}
                aria-expanded={
                  popover?.top === Math.max(16, bubbleTop) &&
                  popover.ids.some((id) => ids.includes(id))
                }
                style={{ top: bubbleTop, left: bubbleLeft }}
                onClick={() => {
                  setPopover({ ids, top: Math.max(16, bubbleTop) });
                  display?.setActiveCommentId(ids[0] ?? null);
                }}
                onMouseEnter={() => display?.setHoveredCommentId(ids[0] ?? null)}
                onMouseLeave={() => display?.setHoveredCommentId(null)}
                className={cn(
                  "pointer-events-auto absolute inline-flex size-6 items-center justify-center rounded-full border text-[11px] font-semibold shadow-raise transition-colors",
                  isActive
                    ? "border-comment-ink bg-comment-bg-active text-comment-ink"
                    : "border-comment-border bg-card text-comment-ink hover:bg-comment-bg",
                )}
              >
                {ids.length}
              </button>
            );
          })
        : null}

      {/* Single lightweight floating popover (narrow mode or newly created while hidden) */}
      {!showMargin && popover && popoverItems.length > 0 ? (
        <div
          ref={popoverRef}
          data-comment-thread-popover=""
          role="dialog"
          aria-label={t`Comment thread`}
          style={{ top: popover.top, left: popoverLeft }}
          className="pointer-events-auto absolute z-30 flex max-h-[min(28rem,65vh)] w-72 flex-col gap-2 overflow-y-auto"
        >
          {popoverItems.map((item) => (
            <CommentThreadCard
              key={item.commentDocumentId}
              scope={scope}
              onDeleted={onDeleted}
              item={item}
              canComment={canComment}
              active={activeCommentId === item.commentDocumentId}
              onSelect={() => display?.setActiveCommentId(item.commentDocumentId)}
              showQuote
              onClose={() => setPopover(null)}
              className="shadow-float"
            />
          ))}
        </div>
      ) : null}

      {/* Inline floating comment composer */}
      {composer ? (
        <FloatingCommentComposer
          scope={scope}
          selection={composer}
          containerWidth={containerWidth}
          onClose={() => {
            onCloseComposer();
            editor.view.focus();
          }}
          onDone={openCreatedComment}
        />
      ) : null}
    </section>
  );
}

function FloatingCommentComposer({
  scope,
  selection,
  containerWidth,
  onClose,
  onDone,
}: {
  scope: CommentScope;
  selection: CapturedCommentSelection;
  containerWidth: number;
  onClose: () => void;
  onDone: (commentId: string) => void;
}) {
  const [body, setBody] = useState("");
  const addMutation = useAddComment(scope);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed || addMutation.isPending) return;
    try {
      const result = await addMutation.mutateAsync({
        body: trimmed,
        ...(selection.range ? { range: selection.range } : {}),
        ...(selection.passage ? { passage: selection.passage } : {}),
      });
      onDone(
        result.kind === "overlap" ? result.commentDocumentId : result.comment.commentDocumentId,
      );
    } catch (error) {
      notifyFailure({
        key: `comment-add:${scope.documentId}`,
        title: t`Couldn't add comment`,
        detail: error,
      });
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      void submit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (!body.trim()) onClose();
    }
  };

  const clampedLeft = Math.max(
    16,
    containerWidth > 0 ? Math.min(selection.left, containerWidth - 304) : selection.left,
  );

  return (
    <div
      role="dialog"
      aria-label={t`New comment`}
      style={{ top: selection.top, left: clampedLeft }}
      className="pointer-events-auto absolute z-30 flex w-72 flex-col gap-2 rounded-lg border border-comment-border bg-card p-3 shadow-float"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">
          {selection.passage ? <Trans>New comment</Trans> : <Trans>Document comment</Trans>}
        </span>
        <IconButton size="xs" label={t`Cancel`} onClick={onClose}>
          <X className="size-3.5" aria-hidden />
        </IconButton>
      </div>
      {selection.passage ? (
        <blockquote className="line-clamp-2 border-l-2 border-comment-border pl-2.5 text-xs italic text-muted-foreground">
          “{selection.passage}”
        </blockquote>
      ) : null}
      <textarea
        ref={textareaRef}
        rows={3}
        value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t`Add a comment…`}
        disabled={addMutation.isPending}
        className="w-full resize-none rounded-md border border-border-subtle bg-paper px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-focus focus:outline-none"
      />
      <div className="flex items-center justify-end gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="quiet"
          disabled={addMutation.isPending}
          onClick={onClose}
        >
          <Trans>Cancel</Trans>
        </Button>
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={addMutation.isPending || !body.trim()}
          onClick={() => void submit()}
        >
          <Trans>Comment</Trans>
        </Button>
      </div>
    </div>
  );
}
