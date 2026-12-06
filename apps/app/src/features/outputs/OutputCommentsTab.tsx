import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type {
  OutputCommentStatus,
  OutputCommentSummary,
  OutputTargetSummary,
} from "@meridian/contracts/outputs";
import { useMemo, useState } from "react";
import { useOutputComments, useUpdateOutputComment } from "@/client/query/useOutputs";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { ListLine } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useClock } from "@/hooks/use-clock";
import { groupCommentThreads } from "@/lib/comment-threads";
import { formatRelativeTime } from "@/lib/relative-time";
import { outputCommentStatusLabel } from "./output-labels";

type StatusFilter = "open" | "resolved" | "all";
const ALL_ITEMS = "__all__";

export function OutputCommentsTab({
  projectId,
  output,
  itemTitles,
}: {
  projectId: string;
  output: OutputTargetSummary;
  itemTitles: ReadonlyMap<string, string>;
}) {
  const { comments, isLoading, isError, refetch } = useOutputComments(projectId, output.id);
  const updateComment = useUpdateOutputComment(projectId, output.id);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [itemFilter, setItemFilter] = useState<string>(ALL_ITEMS);

  const itemKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const comment of comments) {
      keys.add(comment.itemKey);
    }
    return [...keys].sort((a, b) => (itemTitles.get(a) ?? a).localeCompare(itemTitles.get(b) ?? b));
  }, [comments, itemTitles]);

  const { roots, repliesByParent } = useMemo(() => {
    const { roots: topLevel, repliesByParent: replies } = groupCommentThreads(comments);
    const filtered = topLevel.filter((comment) => {
      if (statusFilter !== "all" && comment.status !== statusFilter) return false;
      if (itemFilter !== ALL_ITEMS && comment.itemKey !== itemFilter) return false;
      return true;
    });
    return { roots: filtered, repliesByParent: replies };
  }, [comments, statusFilter, itemFilter]);

  const handleToggleStatus = (comment: OutputCommentSummary) => {
    const nextStatus: OutputCommentStatus = comment.status === "open" ? "resolved" : "open";
    void updateComment.mutateAsync({ commentId: comment.id, status: nextStatus }).catch((error) => {
      notifyFailure({
        key: `output-comment-update:${comment.id}`,
        title: t`Couldn't update`,
        detail: error,
      });
    });
  };

  const now = useClock(30_000);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SegmentedTabs
          label={t`Filter comments`}
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: "open", label: t`Open` },
            { value: "resolved", label: t`Resolved` },
            { value: "all", label: t`All` },
          ]}
        />
        {itemKeys.length > 1 ? (
          <Select value={itemFilter} onValueChange={setItemFilter}>
            <SelectTrigger size="sm" className="max-w-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ITEMS}>
                <Trans>All chapters</Trans>
              </SelectItem>
              {itemKeys.map((key) => (
                <SelectItem key={key} value={key}>
                  {itemTitles.get(key) ?? key}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </div>

      {isError ? (
        <InlineErrorRow message={t`Couldn't load comments.`} onRetry={() => void refetch()} />
      ) : isLoading ? (
        <ListLine status>
          <Trans>Loading comments…</Trans>
        </ListLine>
      ) : comments.length === 0 ? (
        <ListLine>
          <Trans>No reader comments yet.</Trans>
        </ListLine>
      ) : roots.length === 0 ? (
        <ListLine>
          <Trans>No matching comments.</Trans>
        </ListLine>
      ) : (
        <div className="flex flex-col gap-3">
          {roots.map((comment) => {
            const replies = repliesByParent.get(comment.id) ?? [];
            return (
              <article
                key={comment.id}
                className="flex flex-col gap-2.5 rounded-lg border border-border-subtle bg-background p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">
                      {comment.authorName}
                    </span>
                    <span className={role.rowSecondary}>
                      {itemTitles.get(comment.itemKey) ?? comment.itemKey}
                    </span>
                    <span suppressHydrationWarning className={role.rowSecondary}>
                      {formatRelativeTime(comment.createdAt, now)}
                    </span>
                    <Chip kind="state" tone={comment.status === "open" ? "jade" : "neutral"}>
                      {outputCommentStatusLabel(comment.status)}
                    </Chip>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="quiet"
                    disabled={updateComment.isPending}
                    onClick={() => handleToggleStatus(comment)}
                  >
                    {comment.status === "open" ? <Trans>Resolve</Trans> : <Trans>Reopen</Trans>}
                  </Button>
                </div>

                {comment.anchor.quote ? (
                  <blockquote className="border-l-2 border-border pl-3 text-sm italic text-muted-foreground">
                    “{comment.anchor.quote}”
                  </blockquote>
                ) : null}

                <p className="whitespace-pre-wrap text-sm text-foreground">{comment.body}</p>

                {replies.length > 0 ? (
                  <div className="mt-1 flex flex-col gap-2 border-l border-border-subtle pl-3">
                    {replies.map((reply) => (
                      <div key={reply.id} className="flex flex-col gap-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-foreground">
                            {reply.authorName}
                          </span>
                          <span suppressHydrationWarning className={role.rowSecondary}>
                            {formatRelativeTime(reply.createdAt, now)}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap text-sm text-foreground">{reply.body}</p>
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
  );
}
