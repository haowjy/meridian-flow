import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, MessageSquarePlus } from "lucide-react";
import { useState } from "react";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { WorkName } from "@/components/app/WorkName";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { SettledSearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { RecencyGroupedList } from "../RecencyGroupedList";
import { useChatNavigation } from "../routing/chat-navigation";
import { projectAddressHref } from "../routing/project-address";

export function RecentChatsLanding({ projectId }: { projectId: string }) {
  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <ChatsLanding projectId={projectId} />
    </MainSurface>
  );
}

function ChatsLanding({ projectId }: { projectId: string }) {
  const chat = useChatNavigation();
  const [search, setSearch] = useState<string | null>(null);
  const feed = useProjectChatFeed(projectId, false, search);
  const now = useClock(60_000);
  const startChat = () => void chat.openNewChat();

  if (!search && !feed.isPending && !feed.isError && feed.items.length === 0)
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 text-center">
        <p className="font-medium text-foreground">
          <Trans>No chats yet</Trans>
        </p>
        <Button size="sm" className="mt-5" onClick={startChat}>
          <MessageSquarePlus aria-hidden />
          <Trans>New chat</Trans>
        </Button>
      </div>
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-2xl flex-col p-4 pb-16 sm:p-6">
        <Picker busy={feed.isFetching}>
          <div className="flex items-center gap-2">
            <SettledSearchField
              label={t`Find a chat`}
              value={search}
              onSettle={setSearch}
              listItem
              className="min-w-0 flex-1"
            />
            <IconButton
              variant="default"
              size="sm"
              label={t`New chat`}
              onClick={startChat}
              className="shrink-0"
            >
              <MessageSquarePlus aria-hidden />
            </IconButton>
          </div>
          <RecentChats
            projectId={projectId}
            feed={feed}
            search={search}
            now={now}
            onOpen={(chatId) => {
              focusMain();
              void chat.openChat(chatId);
            }}
          />
        </Picker>
      </div>
    </div>
  );
}

function RecentChats({
  projectId,
  feed,
  search,
  now,
  onOpen,
}: {
  projectId: string;
  feed: ReturnType<typeof useProjectChatFeed>;
  search: string | null;
  now: number;
  onOpen: (chatId: string) => void;
}) {
  if (feed.isPending)
    return (
      <div className="flex flex-col gap-2" role="status" aria-busy="true">
        <span className="sr-only">
          <Trans>Loading recent chats</Trans>
        </span>
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} className="h-8 w-full motion-reduce:animate-none" />
        ))}
      </div>
    );
  if (feed.isError && feed.items.length === 0)
    return (
      <InlineErrorRow
        message={<Trans>Couldn't load chats.</Trans>}
        onRetry={() => void feed.refetch()}
      />
    );
  if (search && feed.items.length === 0 && !feed.hasNextPage)
    return (
      <ListLine density="menu">
        <Trans>No chats match “{search}”.</Trans>
      </ListLine>
    );
  return (
    <div
      className={cn(
        "flex flex-col gap-2 transition-opacity",
        feed.isPlaceholderData && "opacity-60",
      )}
    >
      <RecencyGroupedList
        items={feed.items}
        now={now}
        timestamp={(item) => item.lastActivityAt}
        itemKey={(item) => item.id}
        renderItem={(item) => (
          <RecentChatRow item={item} projectId={projectId} now={now} onOpen={onOpen} />
        )}
      />
      {feed.isError || feed.isFetchNextPageError ? (
        <p className="mt-5 text-xs text-muted-foreground">
          <Trans>Couldn't load more chats.</Trans>{" "}
          <button
            type="button"
            onClick={() => void (feed.isFetchNextPageError ? feed.fetchNextPage() : feed.refetch())}
            className="text-button text-xs"
          >
            <Trans>Retry</Trans>
          </button>
        </p>
      ) : feed.hasNextPage ? (
        <div className="mt-1">
          <ListRow
            density="menu"
            onOpen={() => void feed.fetchNextPage()}
            disabled={feed.isFetchingNextPage || feed.isPlaceholderData}
            title={
              <span className={role.secondary}>
                {feed.isFetchingNextPage ? <Trans>Loading more…</Trans> : <Trans>Show more</Trans>}
              </span>
            }
          />
        </div>
      ) : null}
    </div>
  );
}

function RecentChatRow({
  item,
  projectId,
  now,
  onOpen,
}: {
  item: ProjectChatItem;
  projectId: string;
  now: number;
  onOpen: (chatId: string) => void;
}) {
  return (
    <ListRow
      density="menu"
      href={projectAddressHref({ projectId, destination: { kind: "chat", chatId: item.id } })}
      onOpen={() => onOpen(item.id)}
      icon={MessageSquare}
      title={displayThreadTitle(item.title)}
      meta={
        item.work ? (
          <span className="inline-flex max-w-full min-w-0 items-baseline gap-1">
            <WorkName work={{ ...item.work, name: item.work.title, projectId }} />
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <span aria-hidden className="shrink-0 tabular-nums">
              {formatElapsed(item.lastActivityAt, now)}
            </span>
          </span>
        ) : (
          <span aria-hidden className="shrink-0 tabular-nums">
            {formatElapsed(item.lastActivityAt, now)}
          </span>
        )
      }
    />
  );
}
