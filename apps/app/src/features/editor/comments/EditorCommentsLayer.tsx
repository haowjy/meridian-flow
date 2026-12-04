import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { CommentStatus, WritingCommentItem } from "@meridian/contracts/comments";
import type { Editor } from "@tiptap/core";
import { X } from "lucide-react";
import {
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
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

const MARGIN_CARD_WIDTH = 256;
const MARGIN_GAP = 24;
const MARGIN_RIGHT_PAD = 16;
const CARD_VERTICAL_GAP = 10;
const ESTIMATED_CARD_HEIGHT = 128;

type AnchorGeometry = {
  commentId: string;
  top: number;
  right: number;
};

type GutterGroup = {
  top: number;
  left: number;
  commentIds: string[];
};

type EditorCommentsLayerProps = {
  editor: Editor | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  projectId: string;
  documentId: string;
  draftId: string | null;
  draftWorkId: string | null;
  comments: readonly WritingCommentItem[];
  showComments: boolean;
  showResolved: boolean;
  canComment: boolean;
  composer: CapturedCommentSelection | null;
  onCloseComposer: () => void;
  onEnsureShowComments: () => void;
};

export function EditorCommentsLayer({
  editor,
  scrollRef,
  projectId,
  documentId,
  draftId,
  draftWorkId,
  comments,
  showComments,
  showResolved,
  canComment,
  composer,
  onCloseComposer,
  onEnsureShowComments,
}: EditorCommentsLayerProps) {
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null);
  const [popoverIds, setPopoverIds] = useState<string[] | null>(null);
  const [popoverTop, setPopoverTop] = useState<number>(64);
  const [anchors, setAnchors] = useState<AnchorGeometry[]>([]);
  const [layoutMetrics, setLayoutMetrics] = useState<{
    containerWidth: number;
    proseRight: number;
  }>({ containerWidth: 0, proseRight: 0 });
  const [cardHeights, setCardHeights] = useState<Record<string, number>>({});

  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const commentById = useMemo(() => {
    const map = new Map<string, WritingCommentItem>();
    for (const item of comments) map.set(item.commentDocumentId, item);
    return map;
  }, [comments]);

  // Sync comment statuses, showResolved, and active/hover state to ProseMirror mark views.
  useEffect(() => {
    const display = getCommentDisplay(editor);
    if (!display) return;
    const statuses = new Map<string, CommentStatus>();
    for (const item of comments) {
      statuses.set(item.commentDocumentId, item.status);
    }
    display.setStatuses(statuses);
    display.setShowResolved(showResolved);
  }, [editor, comments, showResolved]);

  useEffect(() => {
    const display = getCommentDisplay(editor);
    if (!display) return;
    display.setActiveCommentId(activeCommentId);
  }, [editor, activeCommentId]);

  useEffect(() => {
    const display = getCommentDisplay(editor);
    if (!display) return;
    display.setHoveredCommentId(hoveredCommentId);
  }, [editor, hoveredCommentId]);

  const canFitMargin =
    layoutMetrics.containerWidth > 0 &&
    layoutMetrics.proseRight > 0 &&
    layoutMetrics.proseRight + MARGIN_GAP + MARGIN_CARD_WIDTH + MARGIN_RIGHT_PAD <=
      layoutMetrics.containerWidth;

  const showMargin = showComments && canFitMargin;

  // Register caret-first prose click handler.
  useEffect(() => {
    const display = getCommentDisplay(editor);
    if (!display) return;
    return display.registerClickHandler((commentId, anchorEl) => {
      setActiveCommentId(commentId);
      if (!showMargin) {
        const scrollEl = scrollRef.current;
        if (scrollEl) {
          const containerRect = scrollEl.getBoundingClientRect();
          const rect = anchorEl.getBoundingClientRect();
          setPopoverTop(Math.max(16, rect.top - containerRect.top + scrollEl.scrollTop));
        }
        setPopoverIds([commentId]);
      } else {
        const cardEl = cardRefs.current.get(commentId);
        cardEl?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      }
    });
  }, [editor, scrollRef, showMargin]);

  // Highlight matching comment card when the editor caret moves into a comment span (no focus steal).
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const handleSelectionUpdate = () => {
      const resolution = getLinkAnswerCache(editor);
      if (!resolution) return;
      const { from } = editor.state.selection;
      const link = linkAt(editor.state, from) ?? linkAt(editor.state, from + 1);
      if (!link) {
        setActiveCommentId(null);
        return;
      }
      const key = linkKeyOfMark(link.attributes);
      const target = chipLinkTarget(key.href);
      if (!target) {
        setActiveCommentId(null);
        return;
      }
      const entry = resolution.read(key);
      if (classifyLinkKind(target, entry, resolution.baseUri) !== "comment") {
        setActiveCommentId(null);
        return;
      }
      setActiveCommentId(commentDocumentIdOf(entry, key));
    };
    editor.on("selectionUpdate", handleSelectionUpdate);
    return () => {
      editor.off("selectionUpdate", handleSelectionUpdate);
    };
  }, [editor]);

  // Measure ProseMirror comment anchor geometry & pane width.
  const measureAnchors = useCallback(() => {
    const scrollEl = scrollRef.current;
    if (!editor || editor.isDestroyed || !scrollEl) return;
    const containerRect = scrollEl.getBoundingClientRect();
    const scrollTop = scrollEl.scrollTop;
    const proseDom = editor.view.dom;
    const computedStyle = window.getComputedStyle(proseDom);
    const padRight = Number.parseFloat(computedStyle.paddingRight) || 0;
    const proseRect = proseDom.getBoundingClientRect();
    const proseRight = proseRect.right - containerRect.left - padRight;

    setLayoutMetrics((prev) =>
      Math.abs(prev.containerWidth - scrollEl.clientWidth) < 1 &&
      Math.abs(prev.proseRight - proseRight) < 1
        ? prev
        : { containerWidth: scrollEl.clientWidth, proseRight },
    );

    const seen = new Set<string>();
    const nextAnchors: AnchorGeometry[] = [];
    const nodes = proseDom.querySelectorAll<HTMLElement>(
      'a[data-link-kind="comment"][data-comment-id]',
    );
    for (const node of nodes) {
      const id = node.getAttribute("data-comment-id");
      if (!id || seen.has(id)) continue;
      const item = commentById.get(id);
      if (!item) continue;
      if (item.status === "resolved" && !showResolved) continue;
      seen.add(id);
      const rect = node.getBoundingClientRect();
      const block = node.closest("p, h1, h2, h3, h4, h5, h6, li, blockquote") ?? node;
      const blockRect = block.getBoundingClientRect();
      nextAnchors.push({
        commentId: id,
        top: Math.max(0, rect.top - containerRect.top + scrollTop),
        right: blockRect.right - containerRect.left,
      });
    }
    nextAnchors.sort((a, b) => a.top - b.top);
    setAnchors(nextAnchors);
  }, [editor, scrollRef, commentById, showResolved]);

  useLayoutEffect(() => {
    measureAnchors();
    const scrollEl = scrollRef.current;
    if (!scrollEl || !editor || editor.isDestroyed) return;
    const observer = new ResizeObserver(() => measureAnchors());
    observer.observe(scrollEl);
    observer.observe(editor.view.dom);
    const onUpdate = () => requestAnimationFrame(measureAnchors);
    editor.on("update", onUpdate);
    const display = getCommentDisplay(editor);
    const unsubDisplay = display?.subscribe(() => requestAnimationFrame(measureAnchors));
    return () => {
      observer.disconnect();
      editor.off("update", onUpdate);
      unsubDisplay?.();
    };
  }, [editor, scrollRef, measureAnchors]);

  // Dismiss single floating popover on Escape or outside click.
  useEffect(() => {
    if (!popoverIds) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        setPopoverIds(null);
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
      setPopoverIds(null);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [popoverIds]);

  // Compute collision-avoided Y positions for floating margin cards.
  const positionedCards = useMemo(() => {
    let minNextTop = 16;
    return anchors.map((anchor) => {
      const top = Math.max(anchor.top - 4, minNextTop);
      const height = cardHeights[anchor.commentId] ?? ESTIMATED_CARD_HEIGHT;
      minNextTop = top + height + CARD_VERTICAL_GAP;
      return { commentId: anchor.commentId, top };
    });
  }, [anchors, cardHeights]);

  // Group anchors into paragraph gutter bubbles when collapsed or narrow.
  const gutterGroups = useMemo<GutterGroup[]>(() => {
    const groups: GutterGroup[] = [];
    const bubbleLeft = Math.max(
      12,
      Math.min(layoutMetrics.containerWidth - 34, layoutMetrics.proseRight + 10),
    );
    for (const anchor of anchors) {
      const existing = groups.find((group) => Math.abs(group.top - anchor.top) < 22);
      if (existing) {
        existing.commentIds.push(anchor.commentId);
      } else {
        groups.push({ top: anchor.top, left: bubbleLeft, commentIds: [anchor.commentId] });
      }
    }
    return groups;
  }, [anchors, layoutMetrics.containerWidth, layoutMetrics.proseRight]);

  const scrollToPassage = useCallback(
    (commentId: string) => {
      setActiveCommentId(commentId);
      if (!editor || editor.isDestroyed) return;
      const el = editor.view.dom.querySelector<HTMLElement>(
        `a[data-link-kind="comment"][data-comment-id="${CSS.escape(commentId)}"]`,
      );
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
    },
    [editor],
  );

  const registerCardRef = useCallback((commentId: string, node: HTMLDivElement | null) => {
    if (!node) {
      cardRefs.current.delete(commentId);
      return;
    }
    cardRefs.current.set(commentId, node);
    const height = Math.ceil(node.getBoundingClientRect().height);
    if (height > 0) {
      setCardHeights((prev) =>
        prev[commentId] === height ? prev : { ...prev, [commentId]: height },
      );
    }
  }, []);

  const marginLeft = Math.max(
    16,
    Math.min(
      layoutMetrics.containerWidth - MARGIN_CARD_WIDTH - MARGIN_RIGHT_PAD,
      layoutMetrics.proseRight + MARGIN_GAP,
    ),
  );

  const popoverLeft = Math.max(
    12,
    Math.min(layoutMetrics.containerWidth - 288 - 16, layoutMetrics.proseRight - 240),
  );

  const popoverItems = useMemo(
    () =>
      popoverIds
        ? popoverIds
            .map((id) => commentById.get(id))
            .filter((item): item is WritingCommentItem => Boolean(item))
        : [],
    [popoverIds, commentById],
  );

  return (
    <section
      className="pointer-events-none absolute inset-x-0 top-0 z-20"
      aria-label={t`Document comments`}
    >
      {/* Expanded wide-pane floating margin cards (no drawer wall, zero prose shift) */}
      {showMargin
        ? positionedCards.map(({ commentId, top }) => {
            const item = commentById.get(commentId);
            if (!item) return null;
            return (
              <div
                key={commentId}
                ref={(node) => registerCardRef(commentId, node)}
                style={{ top, left: marginLeft, width: MARGIN_CARD_WIDTH }}
                className={cn(
                  "pointer-events-auto absolute transition-[top,transform] duration-150 ease-out",
                  activeCommentId === commentId && "-translate-x-1",
                )}
              >
                <CommentThreadCard
                  projectId={projectId}
                  documentId={documentId}
                  draftId={draftId}
                  draftWorkId={draftWorkId}
                  item={item}
                  canComment={canComment}
                  active={activeCommentId === commentId || hoveredCommentId === commentId}
                  onSelect={() => scrollToPassage(commentId)}
                  onMouseEnter={() => setHoveredCommentId(commentId)}
                  onMouseLeave={() => setHoveredCommentId(null)}
                />
              </div>
            );
          })
        : null}

      {/* Collapsed / narrow-pane quiet numbered gutter bubbles */}
      {!showMargin && layoutMetrics.containerWidth > 0
        ? gutterGroups.map((group) => {
            const isActive = group.commentIds.some(
              (id) => id === activeCommentId || id === hoveredCommentId || popoverIds?.includes(id),
            );
            return (
              <button
                key={group.commentIds.join(",")}
                type="button"
                data-comment-gutter-bubble=""
                aria-label={t`View comments (${group.commentIds.length})`}
                aria-expanded={popoverIds?.some((id) => group.commentIds.includes(id)) || false}
                style={{ top: group.top, left: group.left }}
                onClick={() => {
                  setPopoverTop(Math.max(16, group.top));
                  setPopoverIds(group.commentIds);
                  setActiveCommentId(group.commentIds[0] ?? null);
                }}
                onMouseEnter={() => setHoveredCommentId(group.commentIds[0] ?? null)}
                onMouseLeave={() => setHoveredCommentId(null)}
                className={cn(
                  "pointer-events-auto absolute inline-flex size-6 items-center justify-center rounded-full border text-[11px] font-semibold shadow-raise transition-colors",
                  isActive
                    ? "border-comment-ink bg-comment-bg-active text-comment-ink"
                    : "border-comment-border bg-card text-comment-ink hover:bg-comment-bg",
                )}
              >
                {group.commentIds.length}
              </button>
            );
          })
        : null}

      {/* Single lightweight floating popover (collapsed/narrow mode) */}
      {!showMargin && popoverItems.length > 0 ? (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label={t`Comment thread`}
          style={{ top: popoverTop, left: popoverLeft }}
          className="pointer-events-auto absolute z-30 flex w-72 flex-col gap-2"
        >
          {popoverItems.map((item) => (
            <CommentThreadCard
              key={item.commentDocumentId}
              projectId={projectId}
              documentId={documentId}
              draftId={draftId}
              draftWorkId={draftWorkId}
              item={item}
              canComment={canComment}
              active
              showQuote
              onClose={() => setPopoverIds(null)}
              className="shadow-float"
            />
          ))}
        </div>
      ) : null}

      {/* Inline floating comment composer */}
      {composer ? (
        <FloatingCommentComposer
          projectId={projectId}
          documentId={documentId}
          draftId={draftId}
          draftWorkId={draftWorkId}
          selection={composer}
          containerWidth={layoutMetrics.containerWidth}
          onClose={onCloseComposer}
          onCreated={(commentId) => {
            onCloseComposer();
            setActiveCommentId(commentId);
            if (canFitMargin) {
              onEnsureShowComments();
            } else {
              setPopoverTop(Math.max(16, composer.top));
              setPopoverIds([commentId]);
            }
          }}
          onOverlap={(commentId) => {
            onCloseComposer();
            setActiveCommentId(commentId);
            if (canFitMargin) {
              onEnsureShowComments();
            } else {
              setPopoverTop(Math.max(16, composer.top));
              setPopoverIds([commentId]);
            }
          }}
        />
      ) : null}
    </section>
  );
}

function FloatingCommentComposer({
  projectId,
  documentId,
  draftId,
  draftWorkId,
  selection,
  containerWidth,
  onClose,
  onCreated,
  onOverlap,
}: {
  projectId: string;
  documentId: string;
  draftId: string | null;
  draftWorkId: string | null;
  selection: CapturedCommentSelection;
  containerWidth: number;
  onClose: () => void;
  onCreated: (commentId: string) => void;
  onOverlap: (commentId: string) => void;
}) {
  const [body, setBody] = useState("");
  const addMutation = useAddComment({ projectId, documentId, draftId, draftWorkId });
  const composerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    textareaRef.current?.focus();
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !composerRef.current?.contains(event.target)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    return () => window.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  const submit = async () => {
    const trimmed = body.trim();
    if (!trimmed || addMutation.isPending) return;
    try {
      const result = await addMutation.mutateAsync({
        body: trimmed,
        ...(selection.range ? { range: selection.range } : {}),
        ...(selection.passage ? { passage: selection.passage } : {}),
      });
      if (result.kind === "overlap") {
        onOverlap(result.commentDocumentId);
        return;
      }
      onCreated(result.comment.commentDocumentId);
    } catch (error) {
      notifyFailure({
        key: `comment-add:${documentId}`,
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
      onClose();
    }
  };

  const clampedLeft = Math.max(
    16,
    containerWidth > 0 ? Math.min(selection.left, containerWidth - 304) : selection.left,
  );

  return (
    <div
      ref={composerRef}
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
