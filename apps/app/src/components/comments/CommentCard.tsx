import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowUp, Bot, Check, Reply, Trash2 } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { role } from "@/components/ui/roles";
import { formatRelativeTime } from "@/lib/date-groups";
import { cn } from "@/lib/utils";

export type CommentCardReply = {
  id?: string;
  author: string;
  authorLabel?: ReactNode;
  authorIsAi?: boolean;
  authorInitials?: string;
  createdAt?: string | null;
  body: string;
};

/** card: a standalone list item. margin: beside its passage. row: an unboxed row in a page's comments section. */
export type CommentCardLayout = "card" | "margin" | "row";

export type CommentCardProps = {
  author: string;
  authorLabel?: ReactNode;
  authorIsAi?: boolean;
  authorInitials?: string;
  /** The signed-in writer's initials, beside a margin card's reply line. */
  viewerInitials?: string;
  createdAt?: string | null;
  now?: number;
  subtitle?: string | null;
  status: "open" | "resolved";
  quote?: string | null;
  body: string;
  replies?: readonly CommentCardReply[];
  active?: boolean;
  layout?: CommentCardLayout;
  isPending?: boolean;
  openReplySignal?: number;
  onReply?: (body: string) => Promise<void> | void;
  onToggleStatus?: () => void;
  onDelete?: () => void;
  onClick?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  className?: string;
};

function formatCommentTime(value: string | null | undefined, now?: number): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Front matter dates are YYYY-MM-DD without time; show as-is rather than midnight relative time.
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return trimmed;
  return formatRelativeTime(trimmed, now ?? Date.now());
}

function AuthorAvatar({ isAi, initials }: { isAi: boolean; initials: string }) {
  return (
    <Avatar>
      {isAi ? (
        <Bot data-comment-author-ai="" className="size-3.5 text-muted-foreground" />
      ) : (
        initials
      )}
    </Avatar>
  );
}

// Lines a row's text up with its author's name, past the avatar.
const ROW_INDENT = "pl-[1.875rem]";

function fallbackInitials(name: string): string {
  return name.trim()[0]?.toUpperCase() ?? "?";
}

export function CommentCard({
  author,
  authorLabel,
  authorIsAi = false,
  authorInitials,
  viewerInitials,
  createdAt,
  now,
  subtitle,
  status,
  quote,
  body,
  replies = [],
  active = false,
  layout = "card",
  isPending = false,
  openReplySignal,
  onReply,
  onToggleStatus,
  onDelete,
  onClick,
  onMouseEnter,
  onMouseLeave,
  className,
}: CommentCardProps) {
  const [replyDraft, setReplyDraft] = useState("");
  const [replyOpen, setReplyOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (replyOpen) replyInputRef.current?.focus();
  }, [replyOpen]);

  const canReply = Boolean(onReply);

  useEffect(() => {
    if (!openReplySignal || !canReply) return;
    setReplyOpen(true);
    replyInputRef.current?.focus();
  }, [openReplySignal, canReply]);

  const timeLabel = formatCommentTime(createdAt, now);
  const compact = layout !== "card";
  const framed = layout !== "row";
  const margin = layout === "margin";
  // A selected margin card always offers its reply line (Notion); rows open it from Reply.
  const showReplyBox = replyOpen || (margin && active);
  // At rest a margin or row comment shows one line ending in "more" (Notion); a
  // selected margin card, or a row the writer expanded, shows everything.
  const [expanded, setExpanded] = useState(false);
  const collapsed = compact && !(margin ? active : expanded);
  const expandBody = margin ? onClick : () => setExpanded(true);
  const showStatusChip = !compact;
  const statusLabel = status === "open" ? t`Open` : t`Resolved`;

  const submitReply = async () => {
    const trimmed = replyDraft.trim();
    if (!trimmed || !onReply || submitting) return;
    setSubmitting(true);
    try {
      await onReply(trimmed);
      setReplyDraft("");
      setReplyOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleReplyKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submitReply();
    } else if (event.key === "Escape") {
      event.stopPropagation();
      setReplyOpen(false);
      replyInputRef.current?.blur();
    }
  };

  const interactive = Boolean(onClick);
  const handleCardClick = interactive
    ? (event: MouseEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest("button, textarea, input, a")) {
          return;
        }
        onClick?.();
      }
    : undefined;

  const renderReply = (reply: CommentCardReply) => {
    const replyTime = formatCommentTime(reply.createdAt, now);
    return (
      <div className="flex flex-col gap-0.5">
        <div
          className={cn(
            "flex min-w-0 flex-wrap gap-x-2",
            compact ? "items-center" : "items-baseline",
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {compact ? (
              <AuthorAvatar
                isAi={reply.authorIsAi ?? false}
                initials={reply.authorInitials ?? fallbackInitials(reply.author)}
              />
            ) : reply.authorIsAi ? (
              <Bot
                data-comment-author-ai=""
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            ) : null}
            <span className="truncate text-xs font-medium text-foreground">
              {reply.authorLabel ?? reply.author}
            </span>
          </span>
          {replyTime ? (
            <span suppressHydrationWarning className={role.rowSecondary}>
              {replyTime}
            </span>
          ) : null}
        </div>
        <CommentBody
          text={reply.body}
          compact={compact}
          collapsed={collapsed}
          onMore={expandBody}
          className={cn(compact && ROW_INDENT)}
        />
      </div>
    );
  };

  return (
    <article
      data-comment-card=""
      data-active={active ? "true" : undefined}
      onClick={handleCardClick}
      onKeyDown={
        interactive
          ? (event) => {
              if (event.target !== event.currentTarget) return;
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                onClick?.();
              }
            }
          : undefined
      }
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={cn(
        "group/comment flex flex-col transition-colors",
        !framed
          ? "gap-1.5"
          : cn(
              "rounded-lg border bg-card",
              compact ? "gap-2 p-3" : "gap-2.5 bg-background p-4",
              active ? "border-foreground/25 shadow-float" : "border-border-subtle",
              interactive && "cursor-pointer hover:border-border",
            ),
        className,
      )}
    >
      <div className={cn("flex justify-between gap-2", compact ? "items-center" : "items-start")}>
        <div
          className={cn(
            "flex min-w-0 flex-wrap gap-x-2 gap-y-0.5",
            compact ? "items-center" : "items-baseline",
          )}
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {compact ? (
              <AuthorAvatar
                isAi={authorIsAi}
                initials={authorInitials ?? fallbackInitials(author)}
              />
            ) : authorIsAi ? (
              <Bot
                data-comment-author-ai=""
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            ) : null}
            <span
              className={cn(
                "truncate font-medium text-foreground",
                compact ? "text-xs" : "text-sm",
              )}
            >
              {authorLabel ?? author}
            </span>
          </span>
          {subtitle ? <span className={role.rowSecondary}>{subtitle}</span> : null}
          {timeLabel ? (
            <span suppressHydrationWarning className={role.rowSecondary}>
              {timeLabel}
            </span>
          ) : null}
          {showStatusChip ? (
            <Chip kind="state" tone={status === "open" ? "jade" : "neutral"}>
              {statusLabel}
            </Chip>
          ) : null}
        </div>

        <div
          className={cn(
            "flex shrink-0 items-center gap-0.5",
            compact &&
              !active &&
              "opacity-0 transition-opacity group-hover/comment:opacity-100 focus-within:opacity-100 coarse:opacity-100",
          )}
        >
          {onReply && !margin ? (
            <IconButton size="xs" label={t`Reply`} onClick={() => setReplyOpen(true)}>
              <Reply className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
          {onToggleStatus ? (
            compact && status === "open" ? (
              <IconButton
                size="xs"
                label={t`Resolve comment`}
                disabled={isPending}
                onClick={onToggleStatus}
              >
                <Check className="size-3.5" aria-hidden />
              </IconButton>
            ) : (
              <Button
                type="button"
                size="xs"
                variant="quiet"
                disabled={isPending}
                onClick={onToggleStatus}
              >
                {status === "open" ? <Trans>Resolve</Trans> : <Trans>Reopen</Trans>}
              </Button>
            )
          ) : null}
          {onDelete ? (
            <IconButton size="xs" label={t`Delete comment`} disabled={isPending} onClick={onDelete}>
              <Trash2 className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
        </div>
      </div>

      {compact ? (
        <div className="flex flex-col">
          {threadSteps([
            <div key="root" className="flex flex-col gap-1.5">
              {quote ? (
                <blockquote
                  className={cn(
                    "border-l-2 border-border pl-2.5 italic text-muted-foreground",
                    compact ? "line-clamp-2 text-xs" : "text-sm",
                    compact && ROW_INDENT,
                  )}
                >
                  “{quote}”
                </blockquote>
              ) : null}
              <CommentBody
                text={body}
                compact={compact}
                collapsed={collapsed}
                onMore={expandBody}
                className={cn(compact && ROW_INDENT)}
              />
            </div>,
            ...replies.map((reply, index) => (
              <div key={reply.id ?? `${reply.author}-${index}`} className="pl-[1.875rem]">
                {renderReply(reply)}
              </div>
            )),
            ...(onReply && showReplyBox
              ? [
                  <div key="reply-box" className="pl-[1.875rem]">
                    <div className="flex items-start gap-1.5">
                      <Avatar>{viewerInitials ?? "?"}</Avatar>
                      <textarea
                        ref={replyInputRef}
                        rows={1}
                        value={replyDraft}
                        onChange={(event) => setReplyDraft(event.target.value)}
                        onKeyDown={handleReplyKeyDown}
                        onBlur={() => {
                          if (!replyDraft.trim()) setReplyOpen(false);
                        }}
                        placeholder={t`Reply…`}
                        disabled={submitting}
                        className="min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-relaxed text-foreground [field-sizing:content] placeholder:text-muted-foreground focus:outline-none"
                      />
                      <IconButton
                        size="xs"
                        label={t`Reply`}
                        disabled={submitting || !replyDraft.trim()}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => void submitReply()}
                      >
                        <ArrowUp className="size-3.5" aria-hidden />
                      </IconButton>
                    </div>
                  </div>,
                ]
              : []),
          ])}
        </div>
      ) : (
        <>
          {quote ? (
            <blockquote
              className={cn(
                "border-l-2 border-border pl-2.5 italic text-muted-foreground",
                compact ? "line-clamp-2 text-xs" : "text-sm",
                compact && ROW_INDENT,
              )}
            >
              “{quote}”
            </blockquote>
          ) : null}
          <CommentBody
            text={body}
            compact={compact}
            collapsed={collapsed}
            onMore={expandBody}
            className={cn(compact && ROW_INDENT)}
          />
          {replies.length > 0 ? (
            <div className="flex flex-col gap-2 border-l border-border-subtle pl-3">
              {replies.map((reply, index) => (
                <div key={reply.id ?? `${reply.author}-${index}`}>{renderReply(reply)}</div>
              ))}
            </div>
          ) : null}
          {onReply && showReplyBox ? (
            <div className="flex items-start gap-1.5">
              <Avatar>{viewerInitials ?? "?"}</Avatar>
              <textarea
                ref={replyInputRef}
                rows={1}
                value={replyDraft}
                onChange={(event) => setReplyDraft(event.target.value)}
                onKeyDown={handleReplyKeyDown}
                onBlur={() => {
                  if (!replyDraft.trim()) setReplyOpen(false);
                }}
                placeholder={t`Reply…`}
                disabled={submitting}
                className="min-w-0 flex-1 resize-none bg-transparent py-1 text-xs leading-relaxed text-foreground [field-sizing:content] placeholder:text-muted-foreground focus:outline-none"
              />
              <IconButton
                size="xs"
                label={t`Reply`}
                disabled={submitting || !replyDraft.trim()}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void submitReply()}
              >
                <ArrowUp className="size-3.5" aria-hidden />
              </IconButton>
            </div>
          ) : null}
        </>
      )}
    </article>
  );
}

function CommentBody({
  text,
  compact,
  collapsed,
  onMore,
  className,
}: {
  text: string;
  compact: boolean;
  collapsed: boolean;
  onMore?: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLParagraphElement | null>(null);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !collapsed) {
      setOverflows(false);
      return;
    }
    const measure = () =>
      setOverflows(/\n/.test(text.trim()) || element.scrollWidth > element.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [collapsed, text]);

  const textClass = cn("text-foreground", compact ? "text-xs leading-relaxed" : "text-sm");
  if (!collapsed) return <p className={cn("whitespace-pre-wrap", textClass, className)}>{text}</p>;
  return (
    <div className={cn("flex min-w-0 items-baseline gap-1", className)}>
      <p ref={ref} className={cn("min-w-0 flex-1 truncate", textClass)}>
        {text.replace(/\s+/g, " ")}
      </p>
      {overflows && onMore ? (
        <button
          type="button"
          onClick={onMore}
          className="shrink-0 text-xs text-muted-foreground transition-colors hover:text-foreground"
        >
          <Trans>more</Trans>
        </button>
      ) : null}
    </div>
  );
}

// A line from the first comment's avatar runs down the thread and curves into each later step's avatar.
const THREAD_LINE = "before:absolute before:left-[11px] before:border-l before:border-border";
function threadSteps(steps: ReactNode[]) {
  return steps.map((step, index) => (
    <div
      key={(step as { key?: string }).key ?? index}
      className={cn(
        "relative",
        index < steps.length - 1 && "pb-2.5",
        steps.length > 1 &&
          index < steps.length - 1 &&
          cn(THREAD_LINE, "before:-top-1.5 before:bottom-0"),
        index > 0 &&
          "after:absolute after:top-0 after:left-[11px] after:h-3 after:w-[19px] after:rounded-bl-lg after:border-b after:border-l after:border-border",
      )}
    >
      {step}
    </div>
  ));
}
