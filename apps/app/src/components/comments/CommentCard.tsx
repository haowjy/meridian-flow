import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowUp, Bot, Check, Trash2, X } from "lucide-react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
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
  onClose?: () => void;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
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
  onClose,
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

  useEffect(() => {
    if (!openReplySignal || !onReply) return;
    setReplyOpen(true);
    replyInputRef.current?.focus();
  }, [openReplySignal, onReply]);

  const timeLabel = formatCommentTime(createdAt, now);
  const compact = layout !== "card";
  const framed = layout !== "row";
  const margin = layout === "margin";
  // A selected margin card always offers its reply line (Notion); rows open it from Reply.
  const showReplyBox = replyOpen || (margin && active);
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
    }
  };

  const interactive = Boolean(onClick);
  const handleCardClick = interactive
    ? (event: MouseEvent<HTMLElement>) => {
        if (event.target instanceof Element && event.target.closest("button, textarea, input, a")) {
          return;
        }
        onClick?.(event);
      }
    : undefined;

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
                onClick?.(event as unknown as MouseEvent<HTMLElement>);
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
          {onClose ? (
            <IconButton size="xs" label={t`Close`} onClick={onClose}>
              <X className="size-3.5" aria-hidden />
            </IconButton>
          ) : null}
        </div>
      </div>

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

      <p
        className={cn(
          "whitespace-pre-wrap text-foreground",
          compact ? "text-xs leading-relaxed" : "text-sm",
          compact && ROW_INDENT,
        )}
      >
        {body}
      </p>

      {replies.length > 0 ? (
        <div
          className={cn(
            "flex flex-col",
            compact ? "gap-3 pt-1.5" : "gap-2 border-l border-border-subtle pl-3",
          )}
        >
          {replies.map((reply, index) => {
            const replyTime = formatCommentTime(reply.createdAt, now);
            return (
              <div key={reply.id ?? `${reply.author}-${index}`} className="flex flex-col gap-0.5">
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
                <p
                  className={cn(
                    "whitespace-pre-wrap text-foreground",
                    compact ? "text-xs leading-relaxed" : "text-sm",
                    compact && ROW_INDENT,
                  )}
                >
                  {reply.body}
                </p>
              </div>
            );
          })}
        </div>
      ) : null}

      {onReply ? (
        showReplyBox ? (
          <div className={cn("flex items-start gap-1.5 pt-1", !margin && ROW_INDENT)}>
            {margin ? <Avatar>{viewerInitials ?? "?"}</Avatar> : null}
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
        ) : margin ? null : (
          <div className={cn(compact && ROW_INDENT)}>
            <button
              type="button"
              onClick={() => setReplyOpen(true)}
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              <Trans>Reply</Trans>
            </button>
          </div>
        )
      ) : null}
    </article>
  );
}
