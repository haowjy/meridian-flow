import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectChatItem } from "@meridian/contracts/protocol";
import { MessageSquare, Pin, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { effectiveChatState, usePendingSendThreadIds } from "@/client/query/chat-state";
import { useProjectChatFeed } from "@/client/query/useProjectChatFeed";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { ChatStateMark, needsYouLabel } from "@/components/app/ChatStateMark";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { WorkName } from "@/components/app/WorkName";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Picker } from "@/components/ui/picker";
import { role } from "@/components/ui/roles";
import { SettledSearchField } from "@/components/ui/search-field";
import { ChatColumn } from "@/features/chat/ChatColumn";
import { CreationComposer } from "@/features/chat/CreationComposer";
import type { ComposerHandle } from "@/features/chat/composer";
import { useChatPaneDrop } from "@/features/chat/use-chat-pane-drop";
import { focusMain } from "@/features/editor/focus-on-open";
import { MainSurface } from "@/features/editor/MainSurface";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { displayThreadTitle } from "@/lib/thread-title";
import { cn } from "@/lib/utils";
import { useChatNavigation } from "../routing/chat-navigation";
import { projectAddressHref } from "../routing/project-address";

const CONTINUE_LIMIT = 5;

export function ChatHome({ projectId }: { projectId: string }) {
  return (
    <MainSurface joined className="flex min-h-0 flex-1 flex-col">
      <ChatHomeContent projectId={projectId} />
    </MainSurface>
  );
}

function ChatHomeContent({ projectId }: { projectId: string }) {
  const chat = useChatNavigation();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const pendingShowMoreFocus = useRef<number | null>(null);
  const feed = useProjectChatFeed(projectId, { search });
  const { noWork } = useWorks(projectId);
  const noWorkId = noWork?.id ?? null;
  const now = useClock(60_000);
  const { canEditSpace } = useSpaceRole(projectId);
  const pendingSends = usePendingSendThreadIds();
  const composerRef = useRef<ComposerHandle>(null);
  const paneDrop = useChatPaneDrop({ enabled: canEditSpace, composerRef });

  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  const closeSearch = () => {
    pendingShowMoreFocus.current = null;
    setSearch(null);
    setSearchOpen(false);
    requestAnimationFrame(() => searchTriggerRef.current?.focus());
  };

  const visible = useMemo(
    () => (search ? feed.items : feed.items.slice(0, CONTINUE_LIMIT)),
    [feed.items, search],
  );
  const showShelf = searchOpen || Boolean(search) || feed.isError || visible.length > 0;
  const loadingMore = feed.isFetchingNextPage || feed.isPlaceholderData;

  // When Show more loads the final page (or errors), the button unmounts and focus drops to body;
  // keep focus inside Picker so Escape and keyboard navigation keep working.
  useEffect(() => {
    const targetIndex = pendingShowMoreFocus.current;
    if (targetIndex === null || feed.isFetchingNextPage) return;
    pendingShowMoreFocus.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const items = listRef.current?.querySelectorAll<HTMLElement>("[data-list-item]");
    const target =
      items?.[targetIndex] ??
      items?.[items.length - 1] ??
      pickerRef.current?.querySelector<HTMLElement>("button") ??
      searchInputRef.current;
    target?.focus({ preventScroll: true });
  }, [feed.isFetchingNextPage, visible.length, feed.hasNextPage, feed.isFetchNextPageError]);

  const loadMore = () => {
    if (loadingMore) return;
    pendingShowMoreFocus.current = visible.length;
    void feed.fetchNextPage();
  };

  const openChat = (chatId: string) => {
    focusMain();
    void chat.openChat(chatId);
  };

  return (
    <section
      aria-label={t`Chat home`}
      className="relative min-h-0 flex-1 overflow-y-auto"
      {...paneDrop.dropProps}
    >
      <ChatColumn className="flex min-h-full flex-col justify-center py-12">
        <h1 className="sr-only">
          <Trans>Chat home</Trans>
        </h1>

        {canEditSpace ? (
          <CreationComposer
            ref={composerRef}
            projectId={projectId}
            newChatFocusRequestId={chat.newChatFocusRequestId}
            onNewChatFocusHandled={chat.consumeNewChatFocusRequest}
          />
        ) : null}

        {showShelf ? (
          <div className={cn("mx-auto w-full max-w-xl", canEditSpace && "mt-7")}>
            <Picker
              ref={pickerRef}
              busy={feed.isFetching}
              label={t`Recent chats`}
              onEscape={searchOpen ? closeSearch : undefined}
            >
              <div className="mb-1.5 flex h-7 items-center justify-between gap-2">
                <h2 className={cn(role.subgroupLabel, searchOpen && "hidden sm:block")}>
                  {search ? <Trans>Results</Trans> : <Trans>Recent</Trans>}
                </h2>
                {searchOpen ? (
                  <SettledSearchField
                    ref={searchInputRef}
                    size="xs"
                    listItem
                    value={search}
                    onSettle={setSearch}
                    onDismiss={closeSearch}
                    label={t`Find a chat`}
                    className="min-w-0 flex-1 sm:w-56 sm:flex-none"
                  />
                ) : (
                  <IconButton
                    ref={searchTriggerRef}
                    variant="quiet"
                    size="xs"
                    label={t`Find a chat`}
                    onClick={openSearch}
                  >
                    <Search aria-hidden className="size-3.5" />
                  </IconButton>
                )}
              </div>

              {feed.isError && visible.length === 0 ? (
                <InlineErrorRow
                  className="-mx-2"
                  message={<Trans>Couldn't load chats.</Trans>}
                  onRetry={() => void feed.refetch()}
                />
              ) : search && visible.length === 0 && !feed.isFetching && !feed.hasNextPage ? (
                <p className={cn("py-3", role.rowSecondary)}>
                  <Trans>No chats match “{search}”.</Trans>
                </p>
              ) : (
                <ul
                  ref={listRef}
                  className={cn(
                    "flex flex-col gap-0.5 transition-opacity",
                    feed.isPlaceholderData && "opacity-60",
                  )}
                >
                  {visible.map((item) => (
                    <li key={item.id}>
                      <ContinueChatRow
                        item={item}
                        projectId={projectId}
                        noWorkId={noWorkId}
                        now={now}
                        chatState={effectiveChatState(item.chatState, pendingSends.has(item.id))}
                        onOpen={openChat}
                      />
                    </li>
                  ))}
                </ul>
              )}

              {search && feed.isFetchNextPageError ? (
                <InlineErrorRow
                  className="-mx-2"
                  message={<Trans>Couldn't load more chats.</Trans>}
                  onRetry={() => void feed.fetchNextPage()}
                />
              ) : search && feed.hasNextPage ? (
                <div className="pt-1">
                  <Button
                    variant="quiet"
                    size="xs"
                    onClick={loadMore}
                    aria-disabled={loadingMore || undefined}
                    className={role.secondary}
                  >
                    {feed.isFetchingNextPage ? (
                      <Trans>Loading more…</Trans>
                    ) : (
                      <Trans>Show more</Trans>
                    )}
                  </Button>
                </div>
              ) : null}
            </Picker>
          </div>
        ) : !canEditSpace && !feed.isPending ? (
          <div className="flex flex-col items-center justify-center text-center">
            <MessageSquare aria-hidden className={cn("mb-3 size-6", role.secondary)} />
            <p className={cn("font-medium text-foreground", role.row)}>
              <Trans>No chats yet</Trans>
            </p>
          </div>
        ) : null}
      </ChatColumn>
    </section>
  );
}

function ContinueChatRow({
  item,
  projectId,
  noWorkId,
  now,
  chatState,
  onOpen,
}: {
  item: ProjectChatItem;
  projectId: string;
  noWorkId: string | null;
  now: number;
  chatState: ReturnType<typeof effectiveChatState>;
  onOpen: (chatId: string) => void;
}) {
  const title = displayThreadTitle(item.title);
  const hasNamedWork = Boolean(item.work && noWorkId && item.work.id !== noWorkId);

  return (
    <a
      data-list-item
      href={projectAddressHref({
        projectId,
        destination: { kind: "chat", chatId: item.id },
      })}
      title={chatState.state === "needs_you" ? needsYouLabel(chatState.reason) : undefined}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen(item.id);
      }}
      className={cn(
        "focus-ring -mx-2.5 flex items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors outline-none",
        role.hover,
      )}
    >
      <span className="flex size-4 shrink-0 items-center justify-center">
        {chatState.state === "working" || chatState.state === "needs_you" ? (
          <ChatStateMark state={chatState.state} reason={chatState.reason} />
        ) : item.isFavorite ? (
          <Pin aria-hidden className={cn("size-3.5", role.secondary)} />
        ) : (
          <MessageSquare aria-hidden className={cn("size-3.5", role.secondary)} />
        )}
      </span>

      <span className={cn("min-w-0 flex-1 truncate text-foreground", role.row)}>{title}</span>

      {chatState.toReview > 0 ? (
        <span
          title={plural(chatState.toReview, {
            one: "# change to review",
            other: "# changes to review",
          })}
          className="shrink-0 rounded-full bg-primary-tint px-1.5 py-0.5 text-xs font-medium text-primary tabular-nums"
        >
          <span aria-hidden>{chatState.toReview}</span>
          <span className="sr-only">
            {plural(chatState.toReview, {
              one: "# change to review",
              other: "# changes to review",
            })}
          </span>
        </span>
      ) : null}

      {hasNamedWork && item.work ? (
        <span
          className={cn(
            "hidden max-w-44 shrink-0 truncate rounded-md bg-ink-fill px-1.5 py-0.5 sm:inline-block",
            role.rowSecondary,
          )}
        >
          <WorkName work={{ ...item.work, name: item.work.title, projectId }} />
        </span>
      ) : null}

      <span aria-hidden className={cn("shrink-0 tabular-nums", role.rowSecondary)}>
        {formatElapsed(item.lastActivityAt, now)}
      </span>
    </a>
  );
}
