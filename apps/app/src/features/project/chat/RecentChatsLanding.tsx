import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, MessageSquarePlus, Search } from "lucide-react";
import { useRef, useState } from "react";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { WorkName } from "@/components/app/WorkName";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { SettledSearchField } from "@/components/ui/search-field";
import { Skeleton } from "@/components/ui/skeleton";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { useChatNavigation } from "../routing/chat-navigation";
import { projectAddressHref } from "../routing/project-address";
import {
  BrowseColumnBar,
  BrowseColumnButton,
  type ColumnSort,
  compareBrowseNames,
  toggleBrowseSort,
} from "../side/SideExplorer";

type ChatSort = ColumnSort<"title" | "work" | "updated">;
const DEFAULT_CHAT_SORT: ChatSort = { by: "updated", dir: "desc" };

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
  const [searchOpen, setSearchOpen] = useState(false);
  const [sort, setSort] = useState<ChatSort>(DEFAULT_CHAT_SORT);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const feed = useProjectChatFeed(projectId, { search });
  const now = useClock(60_000);
  const startChat = () => void chat.openNewChat();

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  const closeSearch = () => {
    setSearch(null);
    setSearchOpen(false);
    requestAnimationFrame(() => searchTriggerRef.current?.focus());
  };

  if (!searchOpen && !search && !feed.isPending && !feed.isError && feed.items.length === 0)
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
    <Picker label={t`Chats`} busy={feed.isFetching} className="gap-0">
      <div className="@container flex min-h-8 shrink-0 items-center gap-1 px-3 coarse:min-h-11">
        <span
          className={cn(
            "min-w-0 flex-1 truncate px-1 text-xs font-medium text-foreground",
            searchOpen && "hidden @md:block",
          )}
        >
          <Trans>Chats</Trans>
        </span>
        <div
          className={cn(
            "flex items-center gap-1",
            searchOpen
              ? "min-w-0 flex-1 @md:ml-auto @md:flex-none @md:pl-2"
              : "ml-auto shrink-0 pl-2",
          )}
        >
          {searchOpen ? (
            <SettledSearchField
              ref={searchInputRef}
              size="xs"
              listItem
              label={t`Find a chat`}
              placeholder={t`Find a chat`}
              value={search}
              onSettle={setSearch}
              onDismiss={closeSearch}
              className="min-w-0 flex-1 @md:w-56 @md:flex-none"
            />
          ) : (
            <IconButton
              ref={searchTriggerRef}
              variant="ghost"
              size="xs"
              label={t`Find a chat`}
              onClick={openSearch}
              className="shrink-0"
            >
              <Search aria-hidden />
            </IconButton>
          )}
          <IconButton
            variant="ghost"
            size="xs"
            label={t`New chat`}
            onClick={startChat}
            className="shrink-0"
          >
            <MessageSquarePlus aria-hidden />
          </IconButton>
        </div>
      </div>
      <div className="@container flex min-h-0 min-w-0 flex-1 flex-col px-3 pt-0 pb-2">
        <PickerResults bound="fill">
          <div className="flex min-h-0 flex-1 flex-col">
            <BrowseColumnBar>
              <BrowseColumnButton
                align="left"
                active={sort.by === "title"}
                dir={sort.dir}
                onClick={() => setSort((prev) => toggleBrowseSort(prev, "title", "asc"))}
              >
                <Trans>Name</Trans>
              </BrowseColumnButton>
              <BrowseColumnButton
                active={sort.by === "work"}
                dir={sort.dir}
                onClick={() => setSort((prev) => toggleBrowseSort(prev, "work", "asc"))}
                className="hidden w-40 @md:flex"
              >
                <Trans>Work</Trans>
              </BrowseColumnButton>
              <BrowseColumnButton
                active={sort.by === "updated"}
                dir={sort.dir}
                onClick={() => setSort((prev) => toggleBrowseSort(prev, "updated", "desc"))}
                className="w-24"
              >
                <Trans>Updated</Trans>
              </BrowseColumnButton>
            </BrowseColumnBar>
            <RecentChats
              projectId={projectId}
              feed={feed}
              searchOpen={searchOpen}
              search={search}
              sort={sort}
              now={now}
              onOpen={(chatId) => {
                focusMain();
                void chat.openChat(chatId);
              }}
            />
          </div>
        </PickerResults>
      </div>
    </Picker>
  );
}

function RecentChats({
  projectId,
  feed,
  searchOpen,
  search,
  sort,
  now,
  onOpen,
}: {
  projectId: string;
  feed: ReturnType<typeof useProjectChatFeed>;
  searchOpen: boolean;
  search: string | null;
  sort: ChatSort;
  now: number;
  onOpen: (chatId: string) => void;
}) {
  if (searchOpen && !search)
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
        <Search className="size-8 text-muted-foreground/40" aria-hidden />
        <p>
          <Trans>Type to find a chat</Trans>
        </p>
      </div>
    );
  if (feed.isPending)
    return (
      <div className="flex flex-col gap-2 py-1" role="status" aria-busy="true">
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
      <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
        <MessageSquare className="size-8 text-muted-foreground/40" aria-hidden />
        <p>
          <Trans>No results found</Trans>
        </p>
      </div>
    );

  const sign = sort.dir === "asc" ? 1 : -1;
  const items = [...feed.items].sort((a, b) => {
    const byTitle = compareBrowseNames(displayThreadTitle(a.title), displayThreadTitle(b.title));
    if (sort.by === "title") return sign * byTitle;
    if (sort.by === "work") {
      const wa = a.work?.title ?? "";
      const wb = b.work?.title ?? "";
      if (Boolean(wa) !== Boolean(wb)) return wa ? -1 : 1;
      const byWork = compareBrowseNames(wa, wb);
      return byWork !== 0 ? sign * byWork : byTitle;
    }
    const ta = Date.parse(a.lastActivityAt);
    const tb = Date.parse(b.lastActivityAt);
    return ta !== tb ? sign * (ta - tb) : byTitle;
  });

  return (
    <div
      className={cn(
        "flex flex-col gap-1 transition-opacity",
        feed.isPlaceholderData && "opacity-60",
      )}
    >
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <li key={item.id}>
            <RecentChatRow item={item} projectId={projectId} now={now} onOpen={onOpen} />
          </li>
        ))}
      </ul>
      {feed.isError || feed.isFetchNextPageError ? (
        <p className="mt-4 px-2 text-xs text-muted-foreground">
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
      trailing={
        <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="hidden w-40 items-center justify-end truncate @md:flex">
            {item.work ? (
              <WorkName work={{ ...item.work, name: item.work.title, projectId }} />
            ) : (
              "—"
            )}
          </span>
          <span className="inline-block w-24 truncate text-right tabular-nums">
            {formatElapsed(item.lastActivityAt, now)}
          </span>
        </span>
      }
    />
  );
}
