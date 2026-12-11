import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { RemoveCommentResult, WritingCommentThread } from "@meridian/contracts/comments";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { ArrowUpDown, ListFilter } from "lucide-react";
import { useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ComposerDraftSnapshot } from "@/client/chat-submissions/composer-document";
import { type CommentScope, useAddComment } from "@/client/query/useComments";
import { notifyFailure } from "@/components/app/failure-toast";
import { Avatar } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { initialsFromName } from "@/features/account/initials";
import { cn } from "@/lib/utils";
import { editorProseHorizontalInset } from "../editor-column";
import { CommentComposer, type CommentComposerHandle } from "./CommentComposer";
import { CommentThreadCard } from "./CommentThreadCard";
import {
  commentDraftScopeKey,
  setChapterCommentDraft,
  settleChapterCommentDraft,
  useChapterCommentDraft,
} from "./comment-drafts";

type ChapterCommentFilter = "open" | "resolved" | "all";
type ChapterCommentSort = "newest" | "oldest";

export type ChapterCommentsHandle = {
  scrollToSection: () => void;
  focusComposer: () => void;
};

type ChapterCommentsSectionProps = {
  ref?: React.Ref<ChapterCommentsHandle>;
  scope: CommentScope;
  documentKind?: "chapter" | "note";
  openChapterComments: readonly WritingCommentThread[];
  resolvedComments: readonly WritingCommentThread[];
  anchoredCommentIds: ReadonlySet<string>;
  canComment: boolean;
  onDeleted: (receipt: RemoveCommentResult) => void;
  onSelectAnchoredComment?: (commentId: string) => void;
};

export function ChapterCommentsSection({
  ref,
  scope,
  documentKind = "chapter",
  openChapterComments,
  resolvedComments,
  anchoredCommentIds,
  canComment,
  onDeleted,
  onSelectAnchoredComment,
}: ChapterCommentsSectionProps) {
  const [filter, setFilter] = useState<ChapterCommentFilter>("open");
  const [sort, setSort] = useState<ChapterCommentSort>("newest");
  const draft = useChapterCommentDraft(scope);
  const addMutation = useAddComment(scope);
  const sectionRef = useRef<HTMLElement | null>(null);
  const composerRef = useRef<CommentComposerHandle | null>(null);
  const { user } = useAuth();

  const visibleComments = useMemo(() => {
    const items =
      filter === "open"
        ? [...openChapterComments]
        : filter === "resolved"
          ? [...resolvedComments]
          : [...openChapterComments, ...resolvedComments];
    items.sort((a, b) =>
      sort === "newest" ? b.created.localeCompare(a.created) : a.created.localeCompare(b.created),
    );
    return items;
  }, [filter, sort, openChapterComments, resolvedComments]);

  const filterLabel = filter === "open" ? t`Open` : filter === "resolved" ? t`Resolved` : t`All`;
  const sortLabel = sort === "newest" ? t`Newest` : t`Oldest`;
  const viewerInitials = initialsFromName(user?.firstName, user?.lastName, user?.email);

  useEffect(() => {
    setFilter("open");
  }, [scope.documentId]);

  useImperativeHandle(ref, () => ({
    scrollToSection() {
      sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    },
    focusComposer() {
      const target = composerRef.current ?? sectionRef.current;
      target?.scrollIntoView({ block: "center", behavior: "smooth" });
      composerRef.current?.focus();
    },
  }));

  const submit = async (body: string, submitted: ComposerDraftSnapshot): Promise<void> => {
    try {
      await addMutation.mutateAsync({ body });
      settleChapterCommentDraft(scope, submitted);
    } catch (error) {
      notifyFailure({
        key: `comment-add:${scope.documentId}`,
        title: t`Couldn't add comment`,
        detail: error,
      });
    }
  };

  return (
    <section
      ref={sectionRef}
      data-chapter-comments-section=""
      aria-label={t`Comments`}
      className={cn("shrink-0 pb-16", editorProseHorizontalInset)}
    >
      <div className="flex flex-col gap-5 border-t border-border-subtle pt-6">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">
            <Trans>Comments</Trans>
          </h2>
          <div className="flex items-center gap-0.5">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  size="xs"
                  className={cn(filter !== "open" && "bg-ink-fill text-foreground")}
                  label={t`Filter comments: ${filterLabel}`}
                >
                  <ListFilter className="size-3.5" aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-36">
                <DropdownMenuItem
                  selected={filter === "open"}
                  note={openChapterComments.length}
                  onSelect={() => setFilter("open")}
                >
                  <Trans>Open</Trans>
                </DropdownMenuItem>
                <DropdownMenuItem
                  selected={filter === "resolved"}
                  note={resolvedComments.length}
                  onSelect={() => setFilter("resolved")}
                >
                  <Trans>Resolved</Trans>
                </DropdownMenuItem>
                <DropdownMenuItem
                  selected={filter === "all"}
                  note={openChapterComments.length + resolvedComments.length}
                  onSelect={() => setFilter("all")}
                >
                  <Trans>All</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <IconButton
                  size="xs"
                  className={cn(sort !== "newest" && "bg-ink-fill text-foreground")}
                  label={t`Sort comments: ${sortLabel}`}
                >
                  <ArrowUpDown className="size-3.5" aria-hidden />
                </IconButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-32">
                <DropdownMenuItem selected={sort === "newest"} onSelect={() => setSort("newest")}>
                  <Trans>Newest</Trans>
                </DropdownMenuItem>
                <DropdownMenuItem selected={sort === "oldest"} onSelect={() => setSort("oldest")}>
                  <Trans>Oldest</Trans>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {canComment ? (
          <div className="flex items-start gap-2.5">
            <Avatar className="mt-2">{viewerInitials}</Avatar>
            <CommentComposer
              key={commentDraftScopeKey(scope)}
              ref={composerRef}
              draft={draft}
              onDraftChange={(next) => setChapterCommentDraft(scope, next)}
              onSubmit={submit}
              placeholder={
                documentKind === "note" ? t`Comment on this note` : t`Comment on this chapter`
              }
              submitLabel={t`Comment`}
              disabled={addMutation.isPending}
              className="min-w-0 flex-1 rounded-lg border border-border-subtle bg-card px-3 py-1.5 transition-colors focus-within:border-border"
            />
          </div>
        ) : null}

        {visibleComments.length > 0 ? (
          <div className="flex flex-col gap-5">
            {visibleComments.map((item) => {
              const isResolved = item.status === "resolved";
              const isAnchored = anchoredCommentIds.has(item.commentDocumentId);
              return (
                <div key={item.commentDocumentId} className={cn(isResolved && "opacity-75")}>
                  <CommentThreadCard
                    scope={scope}
                    onDeleted={onDeleted}
                    item={item}
                    canComment={canComment}
                    showQuote
                    quoteLabel={item.quote && !isAnchored ? t`deleted text` : undefined}
                    layout="row"
                    onSelect={
                      isResolved && isAnchored && onSelectAnchoredComment
                        ? () => onSelectAnchoredComment(item.commentDocumentId)
                        : undefined
                    }
                  />
                </div>
              );
            })}
          </div>
        ) : filter === "resolved" ? (
          <p className="text-xs text-muted-foreground">
            <Trans>No resolved comments.</Trans>
          </p>
        ) : null}
      </div>
    </section>
  );
}
