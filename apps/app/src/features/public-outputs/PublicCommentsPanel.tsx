import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputCommentAnchor, PublicOutputComment } from "@meridian/contracts/outputs";
import { CornerDownRight, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { createPublicOutputComment } from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { Textarea } from "@/components/ui/textarea";
import { formatRelativeTime } from "@/lib/date-groups";

const AUTHOR_NAME_STORAGE_KEY = "meridian:public-reader:author-name";

function readStoredAuthorName(): string {
  if (typeof window === "undefined") return "";
  try {
    return window.localStorage.getItem(AUTHOR_NAME_STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

function writeStoredAuthorName(name: string): void {
  if (typeof window === "undefined") return;
  try {
    if (name) window.localStorage.setItem(AUTHOR_NAME_STORAGE_KEY, name);
    else window.localStorage.removeItem(AUTHOR_NAME_STORAGE_KEY);
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export function PublicCommentsPanel({
  slugOrToken,
  currentItemKey,
  comments,
  isLoading,
  isError,
  onRetry,
  isSignedIn,
  draftAnchor,
  onClearAnchor,
  onCommentCreated,
  onClose,
}: {
  slugOrToken: string;
  currentItemKey: string | null;
  comments: readonly PublicOutputComment[];
  isLoading: boolean;
  isError: boolean;
  onRetry: () => void;
  isSignedIn: boolean;
  draftAnchor: OutputCommentAnchor | null;
  onClearAnchor: () => void;
  onCommentCreated: (comment: PublicOutputComment) => void;
  onClose?: () => void;
}) {
  const [authorName, setAuthorName] = useState(readStoredAuthorName);
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<PublicOutputComment | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setReplyTo(null);
    setErrorMessage(null);
  }, [currentItemKey]);

  const { roots, repliesByParent } = useMemo(() => {
    const itemComments = currentItemKey
      ? comments.filter((comment) => comment.itemKey === currentItemKey)
      : comments;
    const byId = new Map(itemComments.map((comment) => [comment.id, comment]));
    const replies = new Map<string, PublicOutputComment[]>();
    const topLevel: PublicOutputComment[] = [];
    for (const comment of itemComments) {
      if (comment.parentId && byId.has(comment.parentId)) {
        const list = replies.get(comment.parentId) ?? [];
        list.push(comment);
        replies.set(comment.parentId, list);
      } else {
        topLevel.push(comment);
      }
    }
    return { roots: topLevel, repliesByParent: replies };
  }, [comments, currentItemKey]);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!currentItemKey) return;
    const trimmedBody = body.trim();
    if (!trimmedBody) return;
    const trimmedName = authorName.trim();
    if (!isSignedIn) {
      writeStoredAuthorName(trimmedName);
    }

    setSubmitting(true);
    setErrorMessage(null);
    void createPublicOutputComment(slugOrToken, {
      itemKey: currentItemKey,
      parentId: replyTo?.id ?? null,
      ...(trimmedName && !isSignedIn ? { authorName: trimmedName } : {}),
      anchor: replyTo ? {} : (draftAnchor ?? {}),
      body: trimmedBody,
    })
      .then((created) => {
        onCommentCreated(created);
        setBody("");
        setReplyTo(null);
        onClearAnchor();
      })
      .catch((error) => {
        const status = httpErrorStatus(error);
        if (status === 429) {
          setErrorMessage(t`Too many comments. Try again in a moment.`);
        } else {
          setErrorMessage(t`Couldn't post comment.`);
        }
      })
      .finally(() => {
        setSubmitting(false);
      });
  };

  const now = Date.now();

  return (
    <div className="flex h-full min-h-0 flex-col bg-chrome">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <h2 className={role.groupLabel}>
          <Trans>Comments</Trans>
        </h2>
        {onClose ? (
          <IconButton size="xs" label={t`Close comments`} onClick={onClose}>
            <X aria-hidden />
          </IconButton>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {isError ? (
          <InlineErrorRow message={t`Couldn't load comments.`} onRetry={onRetry} />
        ) : isLoading ? (
          <ListLine status>
            <Trans>Loading comments…</Trans>
          </ListLine>
        ) : roots.length === 0 ? (
          <ListLine>
            <Trans>No comments on this chapter yet.</Trans>
          </ListLine>
        ) : (
          <div className="flex flex-col gap-3">
            {roots.map((comment) => {
              const replies = repliesByParent.get(comment.id) ?? [];
              return (
                <article
                  key={comment.id}
                  className="flex flex-col gap-2 rounded-lg border border-border-subtle bg-paper p-3"
                >
                  {comment.anchor.quote ? (
                    <blockquote className="border-l-2 border-border pl-2.5 text-xs italic text-muted-foreground">
                      “{comment.anchor.quote}”
                    </blockquote>
                  ) : null}
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-foreground">
                      {comment.authorName}
                    </span>
                    <span className={role.rowSecondary}>
                      {formatRelativeTime(comment.createdAt, now)}
                    </span>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-foreground">{comment.body}</p>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        setReplyTo(comment);
                        onClearAnchor();
                      }}
                      className="focus-ring inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground"
                    >
                      <CornerDownRight className="size-3" aria-hidden />
                      <Trans>Reply</Trans>
                    </button>
                  </div>
                  {replies.length > 0 ? (
                    <div className="flex flex-col gap-2 border-l border-border-subtle pl-2.5">
                      {replies.map((reply) => (
                        <div key={reply.id} className="flex flex-col gap-0.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-xs font-medium text-foreground">
                              {reply.authorName}
                            </span>
                            <span className={role.rowSecondary}>
                              {formatRelativeTime(reply.createdAt, now)}
                            </span>
                          </div>
                          <p className="whitespace-pre-wrap text-xs text-foreground">
                            {reply.body}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </div>

      {currentItemKey ? (
        <form
          onSubmit={handleSubmit}
          className="flex shrink-0 flex-col gap-2 border-t border-border-subtle bg-chrome p-3"
        >
          {draftAnchor?.quote ? (
            <div className="flex items-start justify-between gap-2 rounded-md border border-border-subtle bg-paper px-2.5 py-1.5">
              <p className="line-clamp-2 text-xs italic text-muted-foreground">
                “{draftAnchor.quote}”
              </p>
              <IconButton size="xs" label={t`Remove quote`} onClick={onClearAnchor}>
                <X aria-hidden />
              </IconButton>
            </div>
          ) : null}

          {replyTo ? (
            <div className="flex items-center justify-between gap-2 rounded-md bg-ink-fill px-2.5 py-1 text-xs text-muted-foreground">
              <span className="truncate">
                <Trans>Replying to {replyTo.authorName}</Trans>
              </span>
              <IconButton size="xs" label={t`Cancel reply`} onClick={() => setReplyTo(null)}>
                <X aria-hidden />
              </IconButton>
            </div>
          ) : null}

          {!isSignedIn ? (
            <Input
              value={authorName}
              onChange={(event) => setAuthorName(event.target.value)}
              placeholder={t`Your name (optional)`}
              maxLength={200}
            />
          ) : null}

          <Textarea
            value={body}
            onChange={(event) => setBody(event.target.value)}
            placeholder={t`Add comment…`}
            rows={3}
          />

          {errorMessage ? <InlineErrorRow message={errorMessage} /> : null}

          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={!body.trim() || submitting}>
              {submitting ? <Trans>Posting…</Trans> : <Trans>Post comment</Trans>}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
